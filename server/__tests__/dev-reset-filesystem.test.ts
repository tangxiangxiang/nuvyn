import { describe, expect, it } from 'vitest'
import { parseDarwinMounts } from '../migration/devResetFilesystem.js'

describe('macOS development reset mount inspection', () => {
  it('preserves APFS flags, firmlink source and paths with spaces', () => {
    expect(parseDarwinMounts('/dev/disk1s1 on /System/Volumes/Data (apfs, local, journaled, nobrowse)\n' +
      '/dev/disk3s1 on /Volumes/A (Test Volume) (apfs, local, noowners)\n')).toEqual([
      { device: '/dev/disk1s1', target: '/System/Volumes/Data', options: ['apfs', 'local', 'journaled', 'nobrowse'] },
      { device: '/dev/disk3s1', target: '/Volumes/A (Test Volume)', options: ['apfs', 'local', 'noowners'] },
    ])
  })

  it('rejects ambiguous or incomplete output rather than treating the list as empty', () => {
    expect(() => parseDarwinMounts('/dev/disk3s1 on /Volumes/A\n')).toThrow('cutover-filesystem-unsupported')
    expect(() => parseDarwinMounts('')).toThrow('cutover-filesystem-unsupported')
    expect(() => parseDarwinMounts('/dev/disk3s1 on /Volumes/A on /a (apfs, local)')).toThrow('cutover-filesystem-unsupported')
  })
})
