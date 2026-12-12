import { lstat } from 'node:fs/promises'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import * as git from './history/git.js'
import { historicalBodySha, resolveHistoryMetadataRevision } from './history/metadataRevisions.js'
import { MigrationError, requireMigration } from './migration/errors.js'
import type { NoteRepairCandidate } from '../shared/dataIntegrity.js'

const MAX_BODY = 512 * 1024
const MAX_PREVIEW_CHARS = 16_384
const SHA = /^[0-9a-f]{40}$/

export async function findNoteRepairHistory(db: Database, vault: string, resource: string, documentId: string,
  signal: AbortSignal, selected?: string): Promise<Array<{ candidate: NoteRepairCandidate; raw: string }>> {
  const dotGit = await lstat(path.join(vault, '.git')).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (!dotGit?.isDirectory()) return []
  const vaultId = await git.readExistingNuvynVaultId(vault)
  if (!vaultId) return []
  const rows = db.prepare(`
    SELECT r.commit_sha, r.captured_at FROM history_metadata_revisions r
    JOIN history_metadata_operations o ON o.operation_id = r.operation_id
    WHERE r.vault_id = ? AND r.path_at_revision = ? AND r.document_id = ? AND r.generation_id = ?
      AND r.coverage_kind = 'covered' AND r.body_sha IS NOT NULL
      AND o.kind = 'capture' AND o.state = 'committed' AND o.commit_sha = r.commit_sha
      AND (? IS NULL OR r.commit_sha = ?)
    ORDER BY r.captured_at DESC, r.commit_sha DESC LIMIT 8
  `).all(vaultId, resource, documentId, documentId, selected ?? null, selected ?? null) as
    Array<{ commit_sha: string; captured_at: number }>
  const env = { GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_LITERAL_PATHSPECS: '1', GIT_OPTIONAL_LOCKS: '0' }
  const run = (args: string[], input?: string) => git.run(vault, args, { signal, env, input })
  const candidates: Array<{ candidate: NoteRepairCandidate; raw: string }> = []
  for (const row of rows) {
    signal.throwIfAborted()
    const commit = row.commit_sha
    requireMigration(SHA.test(commit), 'data-repair-source-unverified')
    const revision = resolveHistoryMetadataRevision(db, { vaultId, commitSha: commit, pathAtRevision: resource })
    requireMigration(revision.kind === 'covered' && revision.documentId === documentId && revision.generationId === documentId
      && SHA.test(revision.treeSha), 'data-repair-source-unverified')
    const reachable = await run(['merge-base', '--is-ancestor', commit, 'HEAD'])
    if (reachable.status === 1) continue
    requireMigration(reachable.status === 0, 'data-repair-source-unverified')
    const tree = await run(['rev-parse', commit + '^{tree}'])
    requireMigration(tree.status === 0 && tree.stdout.trim() === revision.treeSha, 'data-repair-source-unverified')
    const object = await run(['ls-tree', '--format=%(objectmode) %(objecttype) %(objectname)', commit, '--', resource])
    const match = /^100(?:644|755) blob ([a-f0-9]{40})$/.exec(object.stdout.trim())
    requireMigration(object.status === 0 && match?.[1], 'data-repair-source-unverified')
    const blob = match[1]
    const size = await run(['cat-file', '-s', blob])
    const length = Number(size.stdout.trim())
    requireMigration(size.status === 0 && /^\d+$/.test(size.stdout.trim()) && Number.isSafeInteger(length), 'data-repair-source-unverified')
    if (length > MAX_BODY) continue
    const body = await run(['cat-file', 'blob', blob])
    const hashObject = await run(['hash-object', '--stdin'], body.stdout)
    const sha256 = historicalBodySha(body.stdout)
    if (body.status !== 0 || hashObject.status !== 0 || hashObject.stdout.trim() !== blob
      || Buffer.byteLength(body.stdout) !== length || sha256 !== revision.bodySha || body.stdout.includes('\0')) {
      throw new MigrationError('data-repair-source-unverified')
    }
    candidates.push({ raw: body.stdout, candidate: { source: 'git-history', resource, commitSha: commit,
      capturedAt: row.captured_at, sha256, bytes: length, preview: body.stdout.slice(0, MAX_PREVIEW_CHARS),
      previewTruncated: body.stdout.length > MAX_PREVIEW_CHARS } })
  }
  return candidates
}
