import { existsSync, readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const readPublic = (file: string) => readFileSync(`public/${file}`, 'utf8')

describe('PWA install foundation', () => {
  it('provides same-origin standalone metadata and existing icons', () => {
    const manifest = JSON.parse(readPublic('manifest.webmanifest'))
    expect(manifest.id).toBe('/')
    expect(manifest.start_url).toBe('/')
    expect(manifest.scope).toBe('/')
    expect(manifest.display).toBe('standalone')
    expect(manifest.icons).toContainEqual({
      src: '/logo-black.svg?brand=water-seal-v3',
      sizes: 'any',
      type: 'image/svg+xml',
      purpose: 'any',
    })
    const html = readFileSync('index.html', 'utf8')
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"')
    expect(html).toContain('rel="icon" type="image/svg+xml" href="/favicon.svg?brand=water-seal-v4"')
    expect(html).toContain('rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png?brand=ink-v2"')
    expect(html).toContain('rel="apple-touch-icon"')

    expect(readPublic('logo.svg')).toContain('stop-color="#A78BFA"')
    expect(readPublic('logo.svg')).toContain('stop-color="#5B6EE1"')
    expect(readPublic('logo-black.svg')).toContain('stroke="#000000"')
    expect(readPublic('logo-white.svg')).toContain('stroke="#FFFFFF"')
    for (const file of ['logo.svg', 'logo-black.svg', 'logo-white.svg']) {
      expect(readPublic(file)).toContain('<circle cx="811.813" cy="212.187" r="64" fill="#C84B42"/>')
    }
    expect(readPublic('logo-ink-light.svg')).toBe(readPublic('logo-black.svg').replaceAll('stroke="#000000"', 'stroke="#27272A"'))
    expect(readPublic('logo-ink-dark.svg')).toBe(readPublic('logo-white.svg').replaceAll('stroke="#FFFFFF"', 'stroke="#D4D4D8"'))
    expect(readPublic('favicon.svg')).toBe(readPublic('logo-ink-light.svg').replace(
      '>\n',
      '>\n  <circle cx="512" cy="512" r="512" fill="#F8FAFC"/>\n',
    ))
    expect(existsSync('public/brain.svg')).toBe(false)
  })

  it('ships real PNG icons at the declared sizes', () => {
    const manifest = JSON.parse(readPublic('manifest.webmanifest'))
    const logo48 = readFileSync('public/logo-48.png')
    expect([...logo48.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    expect(logo48.readUInt32BE(16)).toBe(48)
    expect(logo48.readUInt32BE(20)).toBe(48)
    const favicon = readFileSync('public/favicon-48.png')
    expect(favicon.readUInt32BE(16)).toBe(48)
    expect(favicon.readUInt32BE(20)).toBe(48)
    for (const [src, size, purpose] of [
      ['/pwa-192.png?brand=ink-v2', 192, 'any'],
      ['/pwa-512.png?brand=ink-v2', 512, 'any'],
      ['/pwa-maskable-512.png?brand=ink-v2', 512, 'maskable'],
    ] as const) {
      const icon = manifest.icons.find((entry: { src: string }) => entry.src === src)
      expect(icon).toEqual({
        src,
        sizes: `${size}x${size}`,
        type: 'image/png',
        purpose,
      })
      const assetPath = new URL(src, 'https://nuvyn.local').pathname
      const data = readFileSync(`public${assetPath}`)
      expect([...data.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
      expect(data.toString('ascii', 12, 16)).toBe('IHDR')
      expect(data.readUInt32BE(16)).toBe(size)
      expect(data.readUInt32BE(20)).toBe(size)
    }

    const appleIcon = readFileSync('public/apple-touch-icon.png')
    expect([...appleIcon.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    expect(appleIcon.readUInt32BE(16)).toBe(180)
    expect(appleIcon.readUInt32BE(20)).toBe(180)
    expect(readFileSync('index.html', 'utf8')).toContain(
      '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?brand=ink-v2" />',
    )
  })

  it('intercepts hashed assets but never user data or navigation', () => {
    const listeners = new Map<string, (event: any) => void>()
    const cache = {
      match: async () => null,
      put: async () => {},
    }
    runInNewContext(readPublic('sw.js'), {
      self: {
        location: { origin: 'https://nuvyn.example' },
        addEventListener: (type: string, callback: (event: any) => void) => {
          listeners.set(type, callback)
        },
        clients: { claim: async () => {} },
      },
      caches: {
        keys: async () => [],
        open: async () => cache,
      },
      URL,
      fetch: async () => ({ ok: true, type: 'basic', clone() { return this } }),
    })
    const fetchListener = listeners.get('fetch')
    expect(fetchListener).toBeDefined()
    const intercepts = (url: string, method = 'GET', mode = 'cors') => {
      let intercepted = false
      fetchListener!({
        request: { url, method, mode },
        respondWith(promise: Promise<unknown>) {
          intercepted = true
          void promise.catch(() => {})
        },
      })
      return intercepted
    }
    expect(intercepts('https://nuvyn.example/assets/index-AbCDe123.js')).toBe(true)
    expect(intercepts('https://nuvyn.example/assets/app-AbCDe123.css')).toBe(true)
    expect(intercepts('https://nuvyn.example/api/ledger/transactions')).toBe(false)
    expect(intercepts('https://nuvyn.example/api/vault/files/image.png')).toBe(false)
    expect(intercepts('https://nuvyn.example/diary/2026-10-29')).toBe(false)
    expect(intercepts('https://nuvyn.example/index.html')).toBe(false)
    expect(intercepts('https://nuvyn.example/manifest.webmanifest')).toBe(false)
    expect(intercepts('https://nuvyn.example/logo.svg?brand=water-seal-v3')).toBe(false)
    expect(intercepts('https://nuvyn.example/pwa-512.png?brand=ink-v2')).toBe(false)
    expect(intercepts('https://nuvyn.example/assets/index-AbCDe123.js', 'POST')).toBe(false)
    expect(intercepts('https://nuvyn.example/assets/index-AbCDe123.js', 'GET', 'navigate')).toBe(false)
    expect(intercepts('https://other.example/assets/index-AbCDe123.js')).toBe(false)
  })
})
