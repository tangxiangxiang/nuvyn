import { describe, expect, it } from 'vitest'
import { isSafeInternalRedirect, safeInternalRedirect } from '../auth-redirect'

describe('safe internal auth redirects', () => {
  it.each([
    '/',
    '/note',
    '/note/a/b',
    '/note/a?view=read#section',
    '/note/inbox/a%20b?tag=a%26b&tag=c%2Bd&progress=100%25#part%23two',
    '/diary',
    '/diary?date=2026-11-30',
    '/ledger',
    '/ledger/transactions?period=month#recent',
    '/board',
    '/board/atlas',
    '/projects?create=1',
    '/collections?create=1',
    '/collection/723622ef-e8d5-4946-ba11-1090a2c40905?a=one%26two#refs',
    '/project/723622ef-e8d5-4946-ba11-1090a2c40905?a=one%26two#refs',
    '/bills',
    '/bills/transactions?period=month',
  ])('accepts %s', (value) => {
    expect(safeInternalRedirect(value)).toBe(value)
    expect(isSafeInternalRedirect(value)).toBe(true)
  })

  it('canonicalizes old auth targets while retaining their encoded suffixes', () => {
    expect(safeInternalRedirect('/vault')).toBe('/note')
    expect(safeInternalRedirect('/vault/inbox/a%20b?x=one%26two#section%23two'))
      .toBe('/vault/inbox/a%20b?x=one%26two#section%23two')
    expect(safeInternalRedirect('/vault-tools', '')).toBe('')
  })

  it.each([
    'https://evil.example',
    'http://evil.example',
    '//evil.example',
    '\\\\evil.example',
    '/\\evil',
    '/%5C%5Cevil',
    'javascript:alert(1)',
    'data:text/html,evil',
    '%68%74%74%70%3A%2F%2Fevil.example',
    'https%253A%252F%252Fevil.example',
    '/note/%E0%A4%A',
    '/project/not-a-stable-id',
    '/collection/not-a-stable-id',
    '/note/\u0000bad',
  ])('rejects %s', (value) => {
    expect(safeInternalRedirect(value)).toBe('/note')
    expect(isSafeInternalRedirect(value)).toBe(false)
  })
})
