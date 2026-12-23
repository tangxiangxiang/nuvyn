import path from 'node:path'
import { TextDecoder } from 'node:util'
import { NOTE_IMAGE_UPLOAD_MAX_BYTES, NOTE_SVG_MAX_BYTES } from '../shared/noteImageProtocol.js'
import { CONTENT_DIR, readSafeRelativeFile, SafePathResourceLimitError } from './paths.js'
import { NoteSvgValidationError, sanitizeNoteSvg } from './noteSvg.js'
import { managedNoteImage } from './attachments/managedNoteImage.js'
import { AttachmentTrash } from './attachments/trash.js'
import { getDb } from './db.js'

import {
  MarkdownResourceError, MAX_INCLUDE_BYTES, MAX_SNIPPET_BYTES, isAllowedResourcePath, imageMimeTypeForPath,
  type MarkdownResourceKind,
} from '../shared/markdown/markdownResources.js'

export {
  MarkdownResourceError, MAX_SNIPPET_BYTES, MAX_INCLUDE_BYTES,
  SNIPPET_EXTENSIONS as MARKDOWN_RESOURCE_SNIPPET_EXTENSIONS,
  IMAGE_MIME_BY_EXTENSION as MARKDOWN_RESOURCE_IMAGE_MIME_BY_EXTENSION,
} from '../shared/markdown/markdownResources.js'
export type { MarkdownResourceKind }
export const MAX_IMAGE_BYTES = NOTE_IMAGE_UPLOAD_MAX_BYTES

const RESOURCE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u
const URI_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/u

export type MarkdownResourceReadResult =
  | { kind: 'snippet' | 'include'; path: string; content: string }
  | { kind: 'image'; path: string; content: Buffer; contentType: string }

/**
 * Validate only the canonical logical path accepted by the resource route.
 * This deliberately remains stricter than the author-facing logical resolver:
 * no dot segments ever reach server/paths.ts.
 */
export function validateCanonicalResourcePath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 1024) {
    throw new MarkdownResourceError('resource-invalid-path', 400)
  }
  if (
    value.includes('\\')
    || value.includes('\0')
    || /[\u0000-\u001f\u007f]/u.test(value)
    || value.startsWith('/')
    || value.startsWith('//')
    || URI_SCHEME_RE.test(value)
  ) throw new MarkdownResourceError('resource-invalid-path', 400)

  const segments = value.split('/')
  if (segments.some((segment) => (
    !segment
    || segment === '.'
    || segment === '..'
    || segment.startsWith('.')
    || !RESOURCE_SEGMENT_RE.test(segment)
  ))) throw new MarkdownResourceError('resource-invalid-path', 400)

  return segments.join('/')
}

function extensionOf(resourcePath: string): string {
  return path.posix.extname(resourcePath).toLowerCase()
}

function validateKindAndExtension(kind: unknown, resourcePath: string): MarkdownResourceKind {
  if (kind !== 'snippet' && kind !== 'include' && kind !== 'image') {
    throw new MarkdownResourceError('resource-invalid-kind', 400)
  }
  if (!isAllowedResourcePath(kind, resourcePath)) throw new MarkdownResourceError('resource-unsupported-type', 415)
  return kind
}

function isBinaryText(buffer: Buffer): boolean {
  for (const byte of buffer) {
    if (byte === 0) return true
    if (byte < 9 || (byte > 13 && byte < 32)) return true
  }
  return false
}

function decodeUtf8(buffer: Buffer, preserveBom = false): string {
  if (isBinaryText(buffer)) throw new MarkdownResourceError('resource-binary', 415)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: preserveBom }).decode(buffer)
  } catch {
    throw new MarkdownResourceError('resource-invalid-encoding', 422)
  }
}

function classifyReadError(error: unknown): MarkdownResourceError {
  if (error instanceof MarkdownResourceError) return error
  if (error instanceof SafePathResourceLimitError) {
    return new MarkdownResourceError('resource-size-limit', 413)
  }
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    return new MarkdownResourceError('resource-unavailable', 404)
  }
  return new MarkdownResourceError('resource-unverifiable', 404)
}

export async function readMarkdownResource(
  kindInput: unknown,
  pathInput: unknown,
  signal?: AbortSignal,
  root = CONTENT_DIR,
  readTrashedImage = (path: string) => root === CONTENT_DIR || managedNoteImage(path)
    ? new AttachmentTrash(getDb(), root).read(path) : Promise.resolve(null),
  options?: { exactBytes: true },
): Promise<MarkdownResourceReadResult> {
  if (signal?.aborted) throw new MarkdownResourceError('resource-aborted', 499)
  const resourcePath = validateCanonicalResourcePath(pathInput)
  const kind = validateKindAndExtension(kindInput, resourcePath)
  const maxBytes = kind === 'snippet'
    ? MAX_SNIPPET_BYTES
    : kind === 'include'
      ? MAX_INCLUDE_BYTES
      : extensionOf(resourcePath) === '.svg'
        ? NOTE_SVG_MAX_BYTES
        : MAX_IMAGE_BYTES

  try {
    let value: Buffer | string | null
    try {
      value = await readSafeRelativeFile(root, resourcePath, undefined, { maxBytes, signal })
    } catch (error) {
      // A removed active image directory must not break retained historical
      // bytes. Only absence permits fallback; unsafe/symlink paths still fail.
      if (kind !== 'image' || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      value = null
    }
    if (kind === 'image') {
      // A live trash record also detects an incumbent replacement; never serve
      // unrelated bytes at a recycled image's historical logical identity.
      const recovered = await readTrashedImage(resourcePath)
      if (recovered !== null) value = recovered
    }
    if (value === null) throw new MarkdownResourceError('resource-unavailable', 404)
    if (typeof value === 'string') throw new MarkdownResourceError('resource-not-binary', 500)
    if (kind === 'image') {
      const extension = extensionOf(resourcePath)
      if (extension === '.svg') {
        try {
          const safe = sanitizeNoteSvg(value)
          // The static sanitizer accepts the standard SVG 1.1 DOCTYPE as a
          // compatibility input and drops it. A verbatim export must never
          // reintroduce the external declaration into the downloaded copy.
          if (options?.exactBytes && /<!DOCTYPE\s/iu.test(value.toString('utf8'))) {
            throw new MarkdownResourceError('resource-invalid-svg', 415)
          }
          return {
            kind,
            path: resourcePath,
            content: options?.exactBytes ? value : safe,
            contentType: imageMimeTypeForPath(resourcePath)!,
          }
        } catch (error) {
          const status = error instanceof NoteSvgValidationError && error.code === 'too-large' ? 413 : 415
          throw new MarkdownResourceError('resource-invalid-svg', status)
        }
      }
      return {
        kind,
        path: resourcePath,
        content: value,
        contentType: imageMimeTypeForPath(resourcePath)!,
      }
    }
    return { kind, path: resourcePath, content: decodeUtf8(value, options?.exactBytes) }
  } catch (error) {
    if (signal?.aborted || (error as Error | undefined)?.message === 'operation aborted') {
      throw new MarkdownResourceError('resource-aborted', 499)
    }
    throw classifyReadError(error)
  }
}

export const __testing__ = {
  isBinaryText,
  decodeUtf8,
}
