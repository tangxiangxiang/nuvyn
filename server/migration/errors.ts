export class MigrationError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'MigrationError'
  }
}

export function requireMigration(condition: unknown, code: string): asserts condition {
  if (!condition) throw new MigrationError(code)
}
