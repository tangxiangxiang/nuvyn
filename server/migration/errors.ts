export class MigrationError extends Error {
  readonly code: string

  constructor(code: string) {
    super(code)
    this.name = 'MigrationError'
    this.code = code
  }
}

export function requireMigration(condition: unknown, code: string): asserts condition {
  if (!condition) throw new MigrationError(code)
}
