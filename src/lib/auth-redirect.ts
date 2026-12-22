import { PROJECT_ID_PATTERN } from '../../shared/projects'
import { isPhoneWorkspaceViewport, phoneHomeFallbackPath } from './workspace'

const projectDetailPath = new RegExp(`^/(?:project|collection)/${PROJECT_ID_PATTERN}/?$`)
const REDIRECT_FALLBACK = '/'
const REDIRECT_ORIGIN = 'http://nuvyn.internal'

function decodeFully(value: string): string | null {
  let current = value
  for (let i = 0; i < 3; i += 1) {
    let decoded: string
    try {
      decoded = decodeURIComponent(current)
    } catch {
      return null
    }
    if (decoded === current) return current
    current = decoded
  }
  // A fourth pass would indicate a deliberately nested encoding rather than
  // a normal router query. Reject it instead of guessing at its meaning.
  try {
    if (decodeURIComponent(current) !== current) return null
  } catch {
    return null
  }
  return current
}

/**
 * Normalize a redirect supplied by a login/setup route to a same-origin
 * workspace path. Invalid, external, scheme-relative, backslash-containing,
 * and malformed values all resolve to the safe Home root. Workspace modules
 * such as Ledger and Board are also valid same-origin destinations.
 */
export function safeInternalRedirect(value: unknown, fallback = REDIRECT_FALLBACK): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return fallback
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback
  if (!value.startsWith('/') || value.startsWith('//')) return fallback

  let url: URL
  try {
    url = new URL(value, REDIRECT_ORIGIN)
  } catch {
    return fallback
  }
  if (url.origin !== REDIRECT_ORIGIN || url.username || url.password) return fallback
  // Validate escapes in the pathname without replacing the encoded URL.
  // Decoding the whole destination changes query separators and hash contents.
  const decodedPath = decodeFully(url.pathname)
  if (!decodedPath || decodedPath.startsWith('//') || /[\u0000-\u001f\u007f\\]/.test(decodedPath)) return fallback
  const pathname = /^\/vault\/?$/i.test(url.pathname) ? '/note' : url.pathname
  const isDiaryPath = pathname === '/diary'
  const isNotePath = pathname === '/' || /^\/(?:note|vault)(?:\/|$)/i.test(pathname)
  const isLedgerPath = url.pathname === '/ledger' || url.pathname.startsWith('/ledger/')
  const isBoardPath = url.pathname === '/board' || url.pathname.startsWith('/board/')
  const isLegacyBillsPath = url.pathname === '/bills' || url.pathname.startsWith('/bills/')
  const isProjectPath = (pathname === '/projects' || pathname === '/collections') || projectDetailPath.test(pathname)
  if (!isProjectPath && !isDiaryPath && !isNotePath && !isLedgerPath && !isBoardPath && !isLegacyBillsPath) return fallback
  return `${pathname}${url.search}${url.hash}` || fallback
}

export function isSafeInternalRedirect(value: unknown): value is string {
  return typeof value === 'string' && safeInternalRedirect(value, '') === value
}

/** An explicit safe workspace deep link wins; Home is the desktop entry. */
export function resolvePostAuthPath(redirect: unknown): string {
  const target = safeInternalRedirect(redirect)
  const isHomeTarget = target === '/' || target.startsWith('/?') || target.startsWith('/#')
  return isHomeTarget && isPhoneWorkspaceViewport() ? phoneHomeFallbackPath : target
}
