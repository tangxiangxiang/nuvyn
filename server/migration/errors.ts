export class MigrationError extends Error {
  readonly code: string

  constructor(code: string, options?: ErrorOptions) {
    super(code, options)
    this.name = 'MigrationError'
    this.code = code
  }
}

export function requireMigration(condition: unknown, code: string): asserts condition {
  if (!condition) throw new MigrationError(code)
}
