import { NoteSvgValidationError, sanitizeStaticNoteSvg } from '../shared/noteSvg.js'
import { noteBundleRasterBudget, validateNoteBundleRaster } from './noteBundleRaster.js'
import { NoteBundleValidationError } from './noteBundleZip.js'

/** Resource is an archive path already validated by the ZIP reader, never a host path. */
export function validateBundleSvg(bytes: Uint8Array, resource: string): Uint8Array {
  try {
    return sanitizeStaticNoteSvg(bytes)
  } catch (error) {
    if (!(error instanceof NoteSvgValidationError)) throw error
    throw new NoteBundleValidationError('invalid-bundle-image', {
      kind: 'svg', resource, ...(error.attribute ? { attribute: error.attribute } : {}),
    })
  }
}

export async function validateBundleRaster(
  bytes: Uint8Array, mime: string, resource: string, signal: AbortSignal,
  budget: ReturnType<typeof noteBundleRasterBudget>,
): Promise<void> {
  try {
    await validateNoteBundleRaster(bytes, mime, signal, budget)
  } catch (error) {
    if (!(error instanceof NoteBundleValidationError) || error.code !== 'invalid-bundle-image') throw error
    throw new NoteBundleValidationError(error.code, { kind: 'raster', resource })
  }
}
