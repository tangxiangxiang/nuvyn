import { requireMigration } from '../migration/errors.js'

export function parseDarwinMounts(text: string) {
  const mounts = text.trimEnd().split('\n').map(line => {
    const entry = /^(.*?) on (\/.*) \(([^()]*)\)$/.exec(line)
    requireMigration(entry && !entry[1]!.includes(' on /') && !entry[2]!.includes(' on /'), 'cutover-filesystem-unsupported')
    return { device: entry[1]!, target: entry[2]!, options: entry[3]!.split(', ') }
  })
  requireMigration(mounts.length > 0, 'cutover-filesystem-unsupported')
  return mounts
}
