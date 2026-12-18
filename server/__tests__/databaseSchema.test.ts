import { expect, it } from 'vitest'
import { LATEST_SCHEMA_VERSION, migrationSchemaFingerprint, supportsMigrationSchemaVersion } from '../databaseSchema'

it('resolves the immutable v73, v74, v75 through v77 migration fingerprints by package schema version', () => {
  expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(77)
  expect(migrationSchemaFingerprint(73)).toBe('90bfb44ac52968afbb8719a3ab06fb76c15539ff22514e80b091ff0d46766336')
  expect(migrationSchemaFingerprint(74)).toBe('351f9ef1b0463ca7832904811d4ffb475a4794f0a9226f49f0504a18534927e4')
  expect(supportsMigrationSchemaVersion(74)).toBe(true)
  expect(supportsMigrationSchemaVersion(75)).toBe(true)
  expect(migrationSchemaFingerprint(75)).toBe(migrationSchemaFingerprint(74))
  expect(supportsMigrationSchemaVersion(76)).toBe(true)
  expect(migrationSchemaFingerprint(76)).toBe(migrationSchemaFingerprint(75))
  expect(supportsMigrationSchemaVersion(77)).toBe(true)
  expect(migrationSchemaFingerprint(77)).toBe(migrationSchemaFingerprint(76))
})

it('keeps the v77 fingerprint while pinning the distinct Note Bundle ownership schema', () => {
  expect(supportsMigrationSchemaVersion(78)).toBe(true)
  expect(migrationSchemaFingerprint(78)).not.toBe(migrationSchemaFingerprint(77))
})
