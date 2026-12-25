// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDocumentMetadataById, getPost } from '../../lib/api'
import { getAuthStatus } from '../../lib/auth-api'
import { useAuth } from '../../composables/useAuth'
import { ownerScopedStorageKey, writeStorageKey } from '../../technicalNamespace'
import router from '../index'

vi.mock('../../lib/auth-api', () => ({
  getAuthStatus: vi.fn(),
  login: vi.fn(),
  setupOwner: vi.fn(),
}))
vi.mock('../../lib/api', () => ({ getPost: vi.fn(), getDocumentMetadataById: vi.fn(), getTree: vi.fn() }))
vi.mock('../../views/HomeView.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../../views/DiaryView.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../../views/BoardHomeView.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../../views/LoginView.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../../views/SetupView.vue', () => ({ default: { template: '<div />' } }))
const id = '8f2c91a4-2f13-45e9-9d75-0ade107bbfef'
function metadata(path: string, actualId = id) {
  return { id: actualId, path, title: 'Note', summary: '', tags: [], mood: null, createdAt: 1, updatedAt: 1 }
}
function note(path: string, actualId = id) {
  return { path, raw: 'Note body', content: 'Note body', frontmatter: {}, metadata: metadata(path, actualId), size: 9, mtime: 1 }
}
// Router guard tests assert navigation policy, not VaultView rendering. Keep
// the authenticated redirects independent of the workspace's large lazy
// module graph so the suite does not time out while transforming the view.
vi.mock('../../views/VaultView.vue', () => ({
  default: { template: '<div />' },
}))

const auth = useAuth()

beforeEach(() => {
  auth.resetAuthForTesting()
  localStorage.clear()
  vi.mocked(getAuthStatus).mockReset()
  vi.mocked(getPost).mockReset().mockImplementation(async path => note(path))
  vi.mocked(getDocumentMetadataById).mockReset().mockResolvedValue(metadata('inbox/a b'))
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ vaultId: 'test-vault' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })))
})

afterEach(() => {
  auth.resetAuthForTesting()
  vi.unstubAllGlobals()
})

describe('authentication router guard', () => {
  it('keeps an authenticated root visit on Home regardless of the saved startup preference', async () => {
    const owner = { id: 23, username: 'owner' }
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: true, setupRequired: false, user: owner })
    writeStorageKey(ownerScopedStorageKey('nuvyn.workspace.default', owner), 'ledger')

    await router.push('/?from=home')

    expect(router.currentRoute.value.fullPath).toBe('/?from=home')
  })

  it('preserves the root intent until an unauthenticated user signs in', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: false, setupRequired: false })

    await router.push('/?from=anonymous')

    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/?from=anonymous')
  })

  it('sends authenticated visits to the login page to Home despite a retired preference', async () => {
    const owner = { id: 24, username: 'owner' }
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: true, setupRequired: false, user: owner })
    writeStorageKey(ownerScopedStorageKey('nuvyn.workspace.default', owner), 'board')

    await router.push('/login')

    expect(router.currentRoute.value.path).toBe('/')
  })

  it('keeps phone Home regardless of a retired Ledger preference and blocks Projects routes', async () => {
    const owner = { id: 25, username: 'owner' }
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: true, setupRequired: false, user: owner })
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    writeStorageKey(ownerScopedStorageKey('nuvyn.workspace.default', owner), 'ledger')
    await router.push('/?from=phone')
    expect(router.currentRoute.value.fullPath).toBe('/?from=phone')
    await router.push('/login')
    expect(router.currentRoute.value.path).toBe('/')
    await router.push('/projects?create=1')
    expect(router.currentRoute.value.path).toBe('/')
    await router.push('/project/' + id)
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('uses Home for an unknown desktop route', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: true, setupRequired: false, user: { id: 26, username: 'owner' } })
    await router.push('/not-a-workspace')
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('preserves the complete setup deep link for a first-run workspace visit', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: false, setupRequired: true })

    await router.push('/note/inbox/note?view=read#section')

    expect(router.currentRoute.value.name).toBe('setup')
    expect(router.currentRoute.value.query.redirect).toBe('/note/inbox/note?view=read#section')
  })

  it('waits for unknown auth state instead of mounting a workspace early', async () => {
    let resolveStatus: ((value: { authenticated: false; setupRequired: true }) => void) | undefined
    vi.mocked(getAuthStatus).mockImplementation(() => new Promise((resolve) => {
      resolveStatus = resolve
    }))

    const navigation = router.push('/note')
    await vi.waitFor(() => expect(getAuthStatus).toHaveBeenCalledOnce())
    expect(router.currentRoute.value.path).not.toBe('/note')

    resolveStatus?.({ authenticated: false, setupRequired: true })
    await navigation
    expect(router.currentRoute.value.name).toBe('setup')
  })

  it('preserves a login deep link for an unauthenticated owner', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: false, setupRequired: false })

    await router.push('/vault/a/b?x=a%26b&x=c%2Bd#test%23heading')

    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/vault/a/b?x=a%26b&x=c%2Bd#test%23heading')
  })

  it('redirects the historical Note index and splat without changing decoded parts', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: true, setupRequired: false, user: { id: 1, username: 'owner' } })
    await router.push('/vault')
    expect(router.currentRoute.value.name).toBe('note')
    expect(router.currentRoute.value.fullPath).toBe('/note')
    await router.push('/vault/inbox/folder/a%20b?tag=a%26b&tag=a%2Bb#heading%23two')
    expect(router.currentRoute.value.name).toBe('note-editor')
    expect(router.currentRoute.value.path).toBe(`/note/${id}`)
    expect(router.currentRoute.value.meta.notePost?.metadata?.id).toBe(id)
    expect(router.currentRoute.value.query).toEqual({ tag: ['a&b', 'a+b'] })
    expect(router.currentRoute.value.hash).toBe('#heading#two')
  })

  it.each(['/vault/diary/2026-12-01', '/note/diary/2026-12-01'])('retains the Diary boundary for %s', async (path) => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: false, setupRequired: false })
    await router.push(path + '?date=2026-12-01#entry')
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/diary?date=2026-12-01#entry')
  })

  it('preserves a legacy Ledger deep link for an unauthenticated owner', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: false, setupRequired: false })

    await router.push('/bills/transactions?period=month')

    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/ledger/transactions?period=month')
  })

  it('rejects an external redirect when an authenticated owner visits an auth page', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({
      authenticated: true,
      setupRequired: false,
      user: { id: 1, username: 'owner' },
    })

    await router.push('/login?redirect=https%3A%2F%2Fevil.example')

    expect(router.currentRoute.value.name).toBe('home')
    expect(router.currentRoute.value.fullPath).toBe('/')
  })

  it('normalizes auth-page query values without dropping the expiry notice', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: false, setupRequired: false })

    await router.push('/login?reason=expired&redirect=https%3A%2F%2Fevil.example&extra=ignored')

    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query).toEqual({ reason: 'expired' })
  })

  it('redirects authenticated setup visits to a safe deep route and consumes the query', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({
      authenticated: true,
      setupRequired: false,
      user: { id: 1, username: 'owner' },
    })

    vi.mocked(getDocumentMetadataById).mockResolvedValue(metadata('inbox/note'))
    await router.push('/setup?redirect=%2Fvault%2Finbox%2Fnote%3Fview%3Dread%23section')

    expect(router.currentRoute.value.name).toBe('note-editor')
    expect(router.currentRoute.value.fullPath).toBe(`/note/${id}?view=read#section`)
    expect(router.currentRoute.value.query.redirect).toBeUndefined()
  })

  it('rejects a path reused by another identity and never opens Diary through Note', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: true, setupRequired: false, user: { id: 1, username: 'owner' } })
    vi.mocked(getPost).mockResolvedValueOnce(note('inbox/a b', 'other-id'))
    await router.push(`/note/${id}?probe=reused`)
    expect(router.currentRoute.value.meta.noteProblem).toBe('missing')
    expect(router.currentRoute.value.meta.notePost).toBeUndefined()
    vi.mocked(getPost).mockClear()
    vi.mocked(getDocumentMetadataById).mockResolvedValueOnce(metadata('diary/2026-12-21'))
    await router.push(`/note/${id}?probe=diary`)
    expect(router.currentRoute.value.meta.noteProblem).toBe('missing')
    expect(getPost).not.toHaveBeenCalled()
  })

  it('does not treat a missing UUID permalink as an old filename, even on named navigation', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: true, setupRequired: false, user: { id: 1, username: 'owner' } })
    vi.mocked(getDocumentMetadataById).mockResolvedValue(null)
    await router.push({ name: 'note-path', params: { pathMatch: [id] }, query: { via: 'internal' }, hash: '#heading' })
    expect(router.currentRoute.value.name).toBe('note-editor')
    expect(router.currentRoute.value.params.noteId).toBe(id)
    expect(router.currentRoute.value.fullPath).toBe(`/note/${id}?via=internal#heading`)
    expect(router.currentRoute.value.meta.noteProblem).toBe('missing')
    expect(getPost).not.toHaveBeenCalled()
  })

  it('cannot publish a stale ID lookup after faster navigation', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: true, setupRequired: false, user: { id: 1, username: 'owner' } })
    let finish!: (value: ReturnType<typeof metadata>) => void
    vi.mocked(getDocumentMetadataById).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const first = router.push(`/note/${id}?lookup=slow`)
    await vi.waitFor(() => expect(finish).toBeDefined())
    await router.push('/note')
    finish(metadata('inbox/a b'))
    await first
    expect(router.currentRoute.value.fullPath).toBe('/note')
    expect(getPost).not.toHaveBeenCalled()
  })

  it('keeps setup-required users on the setup page with only a validated redirect', async () => {
    vi.mocked(getAuthStatus).mockResolvedValue({ authenticated: false, setupRequired: true })

    await router.push('/login?redirect=https%3A%2F%2Fevil.example&extra=ignored')

    expect(router.currentRoute.value.name).toBe('setup')
    expect(router.currentRoute.value.query).toEqual({})
  })
})
