import { describe, expect, it, vi, afterEach } from 'vitest'
import { closeSync, constants, fstatSync, openSync, readFileSync, statfsSync, type BigIntStats } from 'node:fs'
import { bindResetMount } from '../instanceReset/mountBoundary.js'

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, closeSync: vi.fn(), fstatSync: vi.fn(), openSync: vi.fn(), readFileSync: vi.fn(), statfsSync: vi.fn() }
})

const stat = (dev: bigint, ino: bigint): BigIntStats => ({
  dev, ino, mode: 0o700n, size: 18n, mtimeNs: 10n, ctimeNs: 11n, birthtimeNs: 1n, nlink: 1n,
  isSymbolicLink: () => false,
}) as BigIntStats
afterEach(() => vi.resetAllMocks())

function setup(root: BigIntStats, file: BigIntStats, mount = '815', filesystem = 0x794c7630) {
  vi.mocked(statfsSync).mockReturnValue({ type: filesystem } as ReturnType<typeof statfsSync>)
  vi.mocked(openSync).mockImplementation(name => name === '/vault' ? 11 : 12)
  vi.mocked(fstatSync).mockImplementation(fd => fd === 11 ? root : file)
  vi.mocked(readFileSync).mockImplementation(name => 'pos:\t0\nmnt_id:\t' + (name === '/proc/self/fdinfo/11' ? '815' : mount) + '\n')
}

describe.runIf(process.platform === 'linux')('OverlayFS reset mount membership', () => {
  it('accepts a different device number on the same kernel mount without rewriting the file identity', () => {
    const root = stat(36n, 1n)
    const file = stat(37n, 2n)
    setup(root, file)
    const boundary = bindResetMount('/vault', root)
    expect(boundary.acceptsDevice('37')).toBe(true)
    expect(() => boundary.assertMember('/vault/a.md', file)).not.toThrow()
    expect(openSync).toHaveBeenCalledWith('/vault/a.md', 0o10000000 | constants.O_NOFOLLOW)
    expect(closeSync).toHaveBeenCalledWith(12)
  })

  it('rejects a nested bind mount even when device and inode match the planned file', () => {
    const root = stat(36n, 1n)
    const file = stat(36n, 2n)
    setup(root, file, '816')
    expect(() => bindResetMount('/vault', root).assertMember('/vault/a.md', file))
      .toThrow('reset-storage-nested-mount')
  })

  it('fails closed when the mount identity or the descriptor identity is not verifiable', () => {
    const root = stat(36n, 1n)
    const file = stat(37n, 2n)
    setup(root, file, '')
    const boundary = bindResetMount('/vault', root)
    expect(() => boundary.assertMember('/vault/a.md', file)).toThrow('reset-storage-mount-unverified')
    expect(() => boundary.assertMember('/vault/a.md', stat(37n, 3n))).toThrow('reset-storage-identity-changed')
  })

  it('does not relax the device check for an ordinary filesystem', () => {
    const root = stat(36n, 1n)
    const file = stat(37n, 2n)
    setup(root, file, '815', 0xef53)
    const boundary = bindResetMount('/vault', root)
    expect(boundary.acceptsDevice('37')).toBe(false)
    expect(() => boundary.assertMember('/vault/a.md', file)).toThrow('reset-storage-nested-mount')
    expect(openSync).not.toHaveBeenCalled()
  })
})
