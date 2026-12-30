import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('../check-brand-residue.mjs', import.meta.url))
const oldBrand = ['Do', 'cus'].join('')
const dinosaur = 'diplo' + oldBrand.toLowerCase()
const catalog = 'src/features/diary/generated/fluentEventEmojiCatalog.ts'

function audit(files: Record<string, string>) {
  const cwd = mkdtempSync(join(tmpdir(), 'nuvyn-brand-audit-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd })
    for (const [path, content] of Object.entries(files)) {
      const file = join(cwd, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content)
    }
    execFileSync('git', ['add', '--all'], { cwd })
    return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

describe('legacy brand audit', () => {
  it('accepts the complete dinosaur keyword in generated emoji metadata', () => {
    expect(audit({ [catalog]: `sauropod ${dinosaur}` }).status).toBe(0)
  })

  it('still rejects the old brand elsewhere in the same catalog', () => {
    const result = audit({ [catalog]: `${dinosaur} ${oldBrand}` })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`content: ${catalog}`)
  })

  it('rejects embedded legacy names even in the catalog', () => {
    expect(audit({ [catalog]: `${dinosaur}App` }).status).toBe(1)
  })

  it('continues to reject legacy brand content and paths outside the catalog', () => {
    const path = `src/${oldBrand}App.ts`
    const result = audit({ [path]: oldBrand, [catalog]: dinosaur })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`path: ${path}`)
    expect(result.stderr).toContain(`content: ${path}`)
  })
})
