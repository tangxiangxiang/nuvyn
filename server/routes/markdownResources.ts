import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { isManagedDiaryPath } from '../../shared/diaryProtocol.js'
import {
  MarkdownResourceError,
  readMarkdownResource,
} from '../markdownResources.js'
import { isPendingBundleResource } from '../noteImportTransaction.js'
import { metadataDb } from './shared.js'
import { requireDiaryBodyAccess } from '../diaryAccess/guard.js'

const markdownResourceRoutes = new Hono()

markdownResourceRoutes.get('/api/markdown-resources', async (c) => {
  try {
    const resourcePath = c.req.query('path')
    const sourcePath = c.req.query('source')
    const bundle = c.req.query('bundle') === '1'
    const expected = bundle ? c.req.query('verify') : undefined
    if (bundle && [resourcePath, sourcePath].some(value =>
      typeof value === 'string' && isManagedDiaryPath(value.replace(/\.md$/iu, '')))) {
      throw new MarkdownResourceError('resource-path-rejected', 400)
    }
    if (expected !== undefined && !/^[a-f0-9]{64}$/u.test(expected)) {
      throw new MarkdownResourceError('resource-invalid-fingerprint', 400)
    }
    // A managed Diary may render ordinary resources only while its existing
    // body-operation lease is current. This reuses the same guard rather than
    // introducing a second resource authorization model; ordinary Markdown
    // callers remain unchanged when no managed source is supplied.
    if (typeof sourcePath === 'string') {
      const bodyAccess = requireDiaryBodyAccess(c, sourcePath)
      if (bodyAccess) return bodyAccess
    }
    if (typeof resourcePath === 'string') {
      const bodyAccess = requireDiaryBodyAccess(c, resourcePath)
      if (bodyAccess) return bodyAccess
    }
    if (resourcePath && isPendingBundleResource(metadataDb(), resourcePath)) {
      throw new MarkdownResourceError('resource-unavailable', 404)
    }
    const result = await readMarkdownResource(
      c.req.query('kind'),
      c.req.query('path'),
      c.req.raw.signal, undefined, undefined, bundle ? { exactBytes: true } : undefined,
    )
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    const digest = bundle ? createHash('sha256').update(result.content).digest('hex') : undefined
    if (expected !== undefined) {
      if (digest !== expected) throw new MarkdownResourceError('resource-changed', 409)
      return c.body(null, 204)
    }
    if (digest) c.header('X-Nuvyn-Resource-SHA256', digest)
    if (result.kind === 'image') {
      const headers = new Headers({
        'Cache-Control': 'no-store',
        'Content-Type': result.contentType,
        'X-Content-Type-Options': 'nosniff',
      })
      if (digest) headers.set('X-Nuvyn-Resource-SHA256', digest)
      if (result.contentType === 'image/svg+xml') {
        headers.set(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; sandbox",
        )
        headers.set('Cross-Origin-Resource-Policy', 'same-origin')
      }
      return new Response(result.content, {
        headers,
      })
    }
    return c.json({ kind: result.kind, path: result.path, content: result.content })
  } catch (error) {
    const resourceError = error instanceof MarkdownResourceError
      ? error
      : new MarkdownResourceError('resource-unavailable', 404)
    c.header('Cache-Control', 'no-store')
    const code = resourceError.code === 'resource-unverifiable' ? 'resource-unavailable' : resourceError.code
    return c.json({ error: 'Unable to load Markdown resource.', code }, resourceError.status as 400)
  }
})

export default markdownResourceRoutes
