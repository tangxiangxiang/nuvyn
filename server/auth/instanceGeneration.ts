import type Database from 'better-sqlite3'
import {
  NUVYN_INSTANCE_GENERATION_META, NUVYN_INSTANCE_GENERATION_PATTERN, NUVYN_LEGACY_INSTANCE_GENERATION,
} from '../../shared/technicalNamespace.js'

export const INSTANCE_GENERATION_SETTING = 'auth.instance-generation.v1'

export function readInstanceGeneration(db: Database.Database): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(INSTANCE_GENERATION_SETTING) as { value: string } | undefined
  if (!row) return NUVYN_LEGACY_INSTANCE_GENERATION
  if (!NUVYN_INSTANCE_GENERATION_PATTERN.test(row.value)) throw new Error('Invalid browser storage generation.')
  return row.value
}

export function instanceGenerationMeta(generation: string) {
  if (!NUVYN_INSTANCE_GENERATION_PATTERN.test(generation)) return null
  return { name: NUVYN_INSTANCE_GENERATION_META, content: generation }
}
