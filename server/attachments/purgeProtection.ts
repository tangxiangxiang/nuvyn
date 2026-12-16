import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isAssetId } from '../../shared/assetProtocol.js'
import type { AttachmentResourceKey } from '../../shared/attachmentProtocol.js'
import { ApiRequestError } from '../apiErrors.js'
import { run as git } from '../history/git.js'
import type { AttachmentReferenceIndex } from './references.js'

function inUse(): never {
  throw new ApiRequestError('ATTACHMENT_TRASH_IN_USE', 409, 'The attachment is still referenced.')
}

export function referencesUnverified(): never {
  throw new ApiRequestError('ATTACHMENT_TRASH_REFERENCES_UNVERIFIED', 409, 'Current and saved historical references could not be verified.')
}

// Accept literal UUID characters and percent-encoded URL characters. A
// substring match is deliberately conservative: old markup need not parse
// with today's renderer to be protected.
function historicalPattern(id: string): string {
  return Array.from(id.toLowerCase()).map(char => {
    const literal = char.charCodeAt(0).toString(16)
    const upper = char.toUpperCase().charCodeAt(0).toString(16)
    const hex = (value: string) => value.replace(/[a-f]/gu, digit => `[${digit}${digit.toUpperCase()}]`)
    return literal === upper ? `(${char}|%${hex(literal)})`
      : `([${char}${char.toUpperCase()}]|%${hex(literal)}|%${hex(upper)})`
  }).join('')
}

async function assertHistoryDoesNotRefer(root: string, id: string, signal: AbortSignal) {
  const options = { signal, env: { GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1' } }
  try {
    const location = await git(root, ['rev-parse', '--show-toplevel', '--is-shallow-repository'], options)
    const [top, shallow, ...extra] = location.stdout.trimEnd().split(/\r?\n/u)
    if (location.status !== 0 || location.stderr || !top || extra.length || shallow !== 'false'
      || path.relative(await fs.realpath(root), await fs.realpath(top)) !== '') return referencesUnverified()
    const pattern = historicalPattern(id)
    const markdown = ':(icase,glob)**/*.md'
    const staged = await git(root, ['-c', 'core.fsmonitor=false', 'grep', '--cached', '--text', '--quiet', '--ignore-case', '--extended-regexp', '-e', pattern, '--', markdown], options)
    if (staged.status === 0 && !staged.stderr) return inUse()
    if (staged.status !== 1 || staged.stderr) return referencesUnverified()
    const history = await git(root, ['log', '--all', '--reflog', '--full-history', '--diff-merges=separate',
      '--no-ext-diff', '--no-textconv', '--no-show-signature', '--text', '--no-renames', '--format=%H', '-1', '-G', pattern, '--', markdown], options)
    if (history.status !== 0 || history.stderr) return referencesUnverified()
    if (history.stdout.trim()) return inUse()
  } catch (error) {
    if (error instanceof ApiRequestError) throw error
    return referencesUnverified()
  }
}

export type PurgeReferenceCheck = (resource: AttachmentResourceKey, id: string) => Promise<void>

/** Reuse exactly one fresh saved-Note snapshot while the write fence is
 * held. If it is invalidated, remaining items fail closed. */
export function createPurgeReferenceCheck(index: AttachmentReferenceIndex, root: string, signal: AbortSignal): PurgeReferenceCheck {
  let prepare: Promise<{ snapshotId: string; notes: ReadonlySet<string>; boards: ReadonlySet<string> }> | undefined
  return async (resource, id) => {
    if (!isAssetId(id) || resource.kind === 'board-material') return referencesUnverified()
    signal.throwIfAborted()
    prepare ??= (async () => {
      await index.refresh(true).catch(() => referencesUnverified())
      const status = index.getStatus()
      const notes = index.protectedImageIds()
      const boards = index.protectedBoardAssetIds()
      if (!notes || !boards || !status.complete || status.state !== 'ready' || !status.snapshotId) return referencesUnverified()
      return { snapshotId: status.snapshotId, notes, boards: new Set(Array.from(boards, value => value.toLowerCase())) }
    })()
    const { snapshotId, notes, boards } = await prepare
    const protectedIds = resource.kind === 'asset' ? boards : notes
    if (protectedIds.has(id.toLowerCase())) return inUse()
    const preview = await index.preview(resource).catch(() => referencesUnverified())
    if (!preview.stale && preview.currentFinding === 'in-use') return inUse()
    if (preview.stale || preview.currentFinding !== 'no-current-reference' || preview.snapshotId !== snapshotId) return referencesUnverified()
    await assertHistoryDoesNotRefer(root, id, signal)
    signal.throwIfAborted()
    const current = index.getStatus()
    if (current.state !== 'ready' || !current.complete || current.snapshotId !== snapshotId) return referencesUnverified()
  }
}
