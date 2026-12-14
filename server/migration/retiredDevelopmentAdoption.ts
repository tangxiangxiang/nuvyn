import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { requireMigration } from './errors.js'

/** An experimental build could select a different active pair. Removing
 * that feature must never implicitly start the dormant original pair. */
export async function rejectRetiredDevelopmentAdoption(checkout: string) {
  const directory = path.join(checkout, '.nuvyn-dev-adoption')
  const state = await lstat(directory).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  requireMigration(!state || state.isDirectory(), 'retired-dev-adoption-unsafe')
  if (!state) return
  const active = await lstat(path.join(directory, 'active.json')).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  requireMigration(!active, 'retired-dev-adoption-active')
}
