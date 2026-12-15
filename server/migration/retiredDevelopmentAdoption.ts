import { lstat, realpath } from 'node:fs/promises'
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

/** An older isolated profile or retained generation isn't eligible for the
 * normal launcher, even if someone passes its roots without the old flag. */
export async function rejectRetiredDevelopmentProfile(roots: string[]) {
  for (const root of roots) {
    let current = await realpath(root).catch(error => {
      if (error.code === 'ENOENT') return path.resolve(root)
      throw error
    })
    while (path.dirname(current) !== current) {
      for (const marker of ['development-reset.sqlite', 'development-reset-browser-key', 'development-reset-intent.json']) {
        const state = await lstat(path.join(current, 'control', marker)).catch(error => {
          if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
          throw error
        })
        requireMigration(!state, 'retired-dev-reset-profile-active')
      }
      current = path.dirname(current)
    }
  }
}
