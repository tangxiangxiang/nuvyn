import { MigrationError } from '../migration/errors.js'

type BlockedPath = { store: 'vault' | 'data'; path: string }
export class ResetStorageBlockers extends MigrationError {
  readonly count: number
  readonly paths: readonly BlockedPath[]

  constructor(code: string, count: number, paths: readonly BlockedPath[], options?: ErrorOptions) {
    super(code, options)
    this.count = count
    this.paths = paths
  }
}

export function resetStorageBlockers(
  code: string, store: BlockedPath['store'], paths: readonly string[], cause?: unknown,
) {
  return new ResetStorageBlockers(code, paths.length, paths.slice(0, 30).map(path => ({ store, path })), { cause })
}
