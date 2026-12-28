import { PROJECT_ID_PATTERN } from '../../shared/projects'
import { createRouter, createWebHistory, type RouteLocationNormalized, type RouteLocationRaw } from 'vue-router'
import { useAuth } from '../composables/useAuth'
import { safeInternalRedirect, resolvePostAuthPath } from '../lib/auth-redirect'
import { getDocumentMetadataById, getPost, getTree, type PostDetail, type TreeNode } from '../lib/api'
import { noteDocumentIdPattern, noteDocumentUrl } from '../lib/note-route'
import { classifyDiaryPath } from '../../shared/diaryProtocol'
import { ensureVaultIdentity } from '../lib/vault-identity'
import { isPhoneWorkspaceViewport, type ChromeStyle, type WorkspaceKind } from '../lib/workspace'

declare module 'vue-router' {
  interface RouteMeta {
    authPage?: boolean
    publicDevPreview?: boolean
    workspace?: boolean
    homeWorkspace?: boolean
    desktopOnly?: boolean
    workspaceKind?: WorkspaceKind
    chromeStyle?: ChromeStyle
    immersive?: boolean
    requiresVaultIdentity?: boolean
    fullWidth?: boolean
    sidebar?: boolean
    notePost?: PostDetail
    noteProblem?: 'missing' | 'unavailable'
    noteFolder?: string
  }
}

const devRoutes = import.meta.env.DEV
  ? [
      {
        path: '/__markdown-test',
        component: () => import('../views/MarkdownTestView.vue'),
        meta: { fullWidth: true, publicDevPreview: true },
      },
      {
        path: '/__spike/board-excalidraw',
        name: 'board-excalidraw-spike',
        component: () => import('../views/BoardExcalidrawSpikeView.vue'),
        meta: { fullWidth: true, publicDevPreview: true },
      },
    ]
  : []

const noteWorkspace = {
  fullWidth: true, workspace: true, workspaceKind: 'vault', chromeStyle: 'workspace', sidebar: true,
} as const
const noteView = () => import('../views/VaultView.vue')

const router = createRouter({
  history: createWebHistory(),
  routes: [
    ...devRoutes,
    {
      path: '/diary',
      name: 'diary',
      component: () => import('../views/DiaryView.vue'),
      meta: { fullWidth: true, workspace: true, workspaceKind: 'diary', chromeStyle: 'workspace', requiresVaultIdentity: false, sidebar: false },
    },
    {
      path: '/',
      name: 'home',
      component: () => import('../views/HomeView.vue'),
      meta: { homeWorkspace: true, fullWidth: true, workspace: true, requiresVaultIdentity: false },
    },
    {
      path: '/projects',
      alias: '/collections', // Keep existing bookmarks working without generating the old URL.
      name: 'projects',
      component: () => import('../views/ProjectView.vue'),
      meta: { homeWorkspace: true, desktopOnly: true, fullWidth: true, workspace: true, requiresVaultIdentity: false },
    },
    {
      path: `/project/:projectId(${PROJECT_ID_PATTERN})`,
      alias: `/collection/:projectId(${PROJECT_ID_PATTERN})`,
      name: 'project-detail',
      component: () => import('../views/ProjectView.vue'),
      meta: { homeWorkspace: true, desktopOnly: true, fullWidth: true, workspace: true, requiresVaultIdentity: false },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('../views/LoginView.vue'),
      meta: { authPage: true },
    },
    {
      path: '/setup',
      name: 'setup',
      component: () => import('../views/SetupView.vue'),
      meta: { authPage: true },
    },
    { path: '/note', name: 'note', component: noteView, meta: noteWorkspace },
    { path: `/note/:noteId(${noteDocumentIdPattern})`, name: 'note-editor', component: noteView, meta: noteWorkspace },
    { path: '/note/:pathMatch(.*)*', name: 'note-path', component: noteView, meta: noteWorkspace },
    { path: '/vault', redirect: to => ({ name: 'note', query: to.query, hash: to.hash }) },
    { path: '/vault/:pathMatch(.*)*', name: 'legacy-note', component: noteView, meta: noteWorkspace },
    {
      path: '/board',
      name: 'board',
      component: () => import('../views/BoardHomeView.vue'),
      meta: {
        fullWidth: true,
        workspace: true,
        workspaceKind: 'board',
        chromeStyle: 'workspace',
        requiresVaultIdentity: false,
        sidebar: false,
      },
    },
    {
      path: '/board/folder/:folderId',
      name: 'board-folder',
      component: () => import('../views/BoardHomeView.vue'),
      meta: {
        fullWidth: true,
        workspace: true,
        workspaceKind: 'board',
        chromeStyle: 'workspace',
        requiresVaultIdentity: false,
        sidebar: false,
      },
    },
    {
      path: '/board/:boardId',
      name: 'board-editor',
      component: () => import('../views/BoardEditorView.vue'),
      meta: {
        fullWidth: true,
        workspace: true,
        workspaceKind: 'board',
        chromeStyle: 'immersive',
        immersive: true,
        requiresVaultIdentity: false,
        sidebar: false,
      },
    },
    {
      path: '/ledger',
      name: 'ledger',
      component: () => import('../views/LedgerView.vue'),
      meta: {
        fullWidth: true,
        workspace: true,
        workspaceKind: 'ledger',
        chromeStyle: 'workspace',
        sidebar: false,
      },
    },
    {
      path: '/ledger/import',
      name: 'ledger-import',
      component: () => import('../views/LedgerImportView.vue'),
      meta: {
        fullWidth: true,
        workspace: true,
        workspaceKind: 'ledger',
        chromeStyle: 'workspace',
        sidebar: false,
      },
    },
    {
      path: '/ledger/budget',
      // A former page bookmark opens the shared dialog on the Ledger workspace.
      redirect: to => ({ name: 'ledger', query: { ...to.query, budgetSettings: '1' }, hash: to.hash }),
    },
    {
      path: '/ledger/calendar',
      name: 'ledger-finance-calendar',
      component: () => import('../views/LedgerFinanceCalendarView.vue'),
      meta: {
        fullWidth: true,
        workspace: true,
        workspaceKind: 'ledger',
        chromeStyle: 'workspace',
        sidebar: false,
      },
    },
    {
      path: '/ledger/transactions',
      name: 'ledger-transactions',
      component: () => import('../views/LedgerTransactionsView.vue'),
      meta: {
        fullWidth: true,
        workspace: true,
        workspaceKind: 'ledger',
        chromeStyle: 'workspace',
        sidebar: false,
      },
    },
    {
      path: '/ledger/accounts',
      name: 'ledger-accounts',
      component: () => import('../views/LedgerAccountsView.vue'),
      meta: {
        fullWidth: true,
        workspace: true,
        workspaceKind: 'ledger',
        chromeStyle: 'workspace',
        sidebar: false,
      },
    },
    {
      path: '/ledger/accounts/:id',
      name: 'ledger-account',
      component: () => import('../views/LedgerAccountDetailView.vue'),
      meta: {
        fullWidth: true,
        workspace: true,
        workspaceKind: 'ledger',
        chromeStyle: 'workspace',
        sidebar: false,
      },
    },
    {
      path: '/bills/transactions',
      redirect: (to) => ({ name: 'ledger-transactions', query: to.query, hash: to.hash }),
      meta: { fullWidth: true, workspace: true, sidebar: false },
    },
    {
      path: '/bills',
      redirect: (to) => ({ name: 'ledger', query: to.query, hash: to.hash }),
      meta: { fullWidth: true, workspace: true, sidebar: false },
    },
    { path: '/:pathMatch(.*)*', redirect: '/', meta: { workspace: true } },
  ],
  scrollBehavior() {
    return { top: 0 }
  },
})

const auth = useAuth()

function intendedRedirect(route: RouteLocationNormalized): string {
  return safeInternalRedirect(route.fullPath)
}

function authRouteTarget(route: RouteLocationNormalized, name: 'login' | 'setup'): true | RouteLocationRaw {
  const redirect = safeInternalRedirect(route.query.redirect, '')
  const query: Record<string, string> = {}
  if (redirect) query.redirect = redirect
  // Keep the informational expiry notice while normalizing away every other
  // auth-page query value. The notice is never treated as an error or a
  // redirect target and is consumed by the LoginView after the next login.
  if (name === 'login' && route.query.reason === 'expired') query.reason = 'expired'

  const currentKeys = Object.keys(route.query)
  const targetKeys = Object.keys(query)
  const alreadyNormalized = route.name === name
    && currentKeys.length === targetKeys.length
    && targetKeys.every((key) => route.query[key] === query[key])
  if (alreadyNormalized) return true

  return Object.keys(query).length > 0
    ? { name, query }
    : { name }
}

let noteRead: AbortController | undefined
router.beforeEach(async (to) => {
  noteRead?.abort()
  noteRead = undefined
  if (to.meta.publicDevPreview) return true
  // The former Diary subtree is not a Note document. Keep its existing Diary gate.
  const notePath = to.params.pathMatch
  if ((to.name === 'note-path' || to.name === 'legacy-note') && Array.isArray(notePath) && notePath[0] === 'diary') {
    return { name: 'diary', query: to.query, hash: to.hash }
  }

  const state = await auth.ensureHydrated()
  // A failed status request remains recoverable through the App shell. Do not
  // mount either VaultView or an auth form based on untrusted/absent data.
  if (state === 'unknown') return false

  if (to.meta.authPage) {
    if (state === 'setup-required') {
      return authRouteTarget(to, 'setup')
    }
    if (state === 'unauthenticated') {
      return authRouteTarget(to, 'login')
    }
    if (state === 'authenticated') {
      return resolvePostAuthPath(to.query.redirect)
    }
    return false
  }

  if (to.meta.workspace) {
    if (state === 'setup-required') {
      return { name: 'setup', query: { redirect: intendedRedirect(to) } }
    }
    if (state === 'unauthenticated') {
      return { name: 'login', query: { redirect: intendedRedirect(to) } }
    }
    if (state === 'authenticated') {
      if (to.meta.desktopOnly && isPhoneWorkspaceViewport()) {
        return { name: 'home', replace: true }
      }
      if (to.meta.requiresVaultIdentity === false) return true
      try {
        await ensureVaultIdentity()
        return true
      } catch {
        // Keep the intended workspace route in the URL while the App shell
        // exposes the recoverable identity retry surface. A 401 is observed
        // by authFetch and transitions auth to unauthenticated; in that case
        // the shared session-expiry observer owns the redirect.
        return auth.state.value !== 'unauthenticated'
      }
    }
  }
  return true
})

function hasNoteFolder(nodes: readonly TreeNode[], target: string): boolean {
  return nodes.some(node => node.kind === 'folder'
    && (node.path === target || (target.startsWith(node.path + '/') && hasNoteFolder(node.children, target))))
}

// Resolve only after the owner session and Vault identity gates. Both reads
// must agree before a stable ID can open a path; a rename or path reuse between
// the reads must never open the new occupant of the old path.
router.beforeResolve(async to => {
  if (auth.state.value !== 'authenticated') return
  const id = to.name === 'note-editor' ? String(to.params.noteId) : null
  const legacy = to.name === 'note-path' || to.name === 'legacy-note'
  if (!id && !legacy) return
  const pending = new AbortController()
  noteRead = pending
  const { signal } = pending
  const ids = to.params.pathMatch
  const legacyPath = Array.isArray(ids) ? ids.join('/') : ''
  const problem = (kind: 'missing' | 'unavailable') => { to.meta.noteProblem = kind }
  try {
    // Named navigation to the compatibility matcher cannot override the ID
    // matcher for a UUID URL. /vault retains explicit historical path lookup.
    if (to.name === 'note-path' && noteDocumentUrl(legacyPath)) {
      return { name: 'note-editor', params: { noteId: legacyPath }, query: to.query, hash: to.hash }
    }
    const location = id ? await getDocumentMetadataById(id, signal) : null
    if (signal.aborted) return false
    if (id && (!location || location.id !== id)) return problem('missing')
    const target = location?.path ?? legacyPath
    if (!target || target.startsWith('@') || classifyDiaryPath(target) !== 'outside') return problem('missing')
    const post = await getPost(target, signal)
    if (signal.aborted) return false
    if (post.path !== target || (id && post.metadata?.id !== id)) return problem('missing')
    // These references are in-memory route data, not saved in browser history.
    const noteId = post.metadata?.id
    if (!id && noteId && noteDocumentUrl(noteId)) {
      return { name: 'note-editor', params: { noteId }, query: to.query, hash: to.hash }
    }
    if (to.name === 'legacy-note') {
      // A readable legacy file without an ID keeps its path as compatibility.
      // A UUID-looking filename must not be reinterpreted as a document ID.
      if (!noteDocumentUrl(target)) return { name: 'note-path', params: { pathMatch: ids }, query: to.query, hash: to.hash }
    }
    to.meta.notePost = post
  } catch (error) {
    if (signal.aborted) return false
    if ((error as { status?: number })?.status !== 404) return problem('unavailable')
    if (!id && legacyPath) {
      try {
        if (hasNoteFolder(await getTree(signal), legacyPath) && !signal.aborted) {
          if (to.name === 'legacy-note' && !noteDocumentUrl(legacyPath)) {
            return { name: 'note-path', params: { pathMatch: ids }, query: to.query, hash: to.hash }
          }
          to.meta.noteFolder = legacyPath
          return
        }
      } catch {
        if (!signal.aborted) return problem('unavailable')
      }
    }
    if (signal.aborted) return false
    problem('missing')
  } finally {
    if (noteRead === pending) noteRead = undefined
  }
})

// The coordinator owns the state transition; the router owns the navigation
// side effect. This keeps the auth module free of a router import/cycle.
auth.onSessionExpired(() => {
  const current = router.currentRoute.value
  if (current.meta.authPage || current.meta.publicDevPreview) return
  const redirect = safeInternalRedirect(current.fullPath)
  void router.replace({ name: 'login', query: { reason: 'expired', redirect } })
})

export default router
