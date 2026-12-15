import path from 'node:path'

/** Exact server-owned state for original-path reset. It is never part of the
 * business payload exported to a migration package. */
export const RESET_CONTROL_DIR = '.nuvyn/instance-reset'
export const resetControlPath = (data: string) => path.join(data, RESET_CONTROL_DIR)
