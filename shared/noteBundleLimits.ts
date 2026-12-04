import { NOTE_BUNDLE_UPLOAD_BYTES } from './noteImportProtocol.js'
import { NOTE_IMAGE_UPLOAD_MAX_BYTES } from './noteImageProtocol.js'

const MiB = 1024 * 1024

/** The transport limits apply to both archive formats, in either direction. */
export const NOTE_BUNDLE_LIMITS = {
  zipBytes: NOTE_BUNDLE_UPLOAD_BYTES,
  expandedBytes: 64 * MiB,
  entryBytes: NOTE_IMAGE_UPLOAD_MAX_BYTES,
  resources: 128,
  entries: 512,
  depth: 32,
  projectReferences: 16_384,
  manifestBytes: MiB,
  readmeBytes: 64 * 1024,
  verificationMs: 45_000,
} as const
