import { expect, test, type Page } from '@playwright/test'
import {
  clearDraftDatabase,
  createDoc,
  draftRowCount,
  interceptAutosaveAborted,
  openDoc,
  reloadApp,
  setEditorContent,
} from './helpers/edit-program'
import {
  createAdditionalOwnerSession,
  readSessionRevokedAt,
  revokeCurrentBrowserSession,
} from './helpers/auth-session'
import { setDiaryAccessLock, unlockDiary } from './helpers/diary-life'

const SETUP_TOKEN = 'nuvyn-auth-browser-setup-token-0123456789'
const OWNER_USERNAME = 'browser-owner'
const OWNER_PASSWORD = 'browser-owner-password-strong-123'

async function seedRetiredWorkspace(page: Page, value: 'ledger' | 'board' | 'diary'): Promise<string> {
  const { user } = await (await page.request.get('/api/auth/status')).json()
  const key = 'nuvyn.workspace.default:' + user.id + ':' + encodeURIComponent(user.username)
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key, value })
  return key
}

async function logoutFromWorkspace(page: Page): Promise<void> {
  await page.locator('.navbar [data-testid="account-button"]').click()
  await page.locator('[data-testid="account-logout"]').click()
  await expect(page).toHaveURL(/\/login(?:\?|$)/)
}

async function signInOwner(page: Page): Promise<void> {
  await page.locator('#login-username').fill(OWNER_USERNAME)
  await page.locator('#login-password').fill(OWNER_PASSWORD)
  await page.locator('.auth-submit').click()
}

async function ensureAuthenticatedOwner(
  page: import('@playwright/test').Page,
  route: string,
): Promise<void> {
  await page.goto(route)
  await expect(page).toHaveURL(/\/(?:setup|login|note)(?:[/?]|$)/)
  await expect(page.locator('.auth-page, .vault')).toBeVisible()
  if (page.url().includes('/setup')) {
    await page.locator('#setup-token').fill(SETUP_TOKEN)
    await page.locator('#setup-username').fill(OWNER_USERNAME)
    await page.locator('#setup-password').fill(OWNER_PASSWORD)
    await page.locator('#setup-confirm-password').fill(OWNER_PASSWORD)
    await page.locator('.auth-submit').click()
  } else if (page.url().includes('/login')) {
    await page.locator('#login-username').fill(OWNER_USERNAME)
    await page.locator('#login-password').fill(OWNER_PASSWORD)
    await page.locator('.auth-submit').click()
  }
  await expect(page).toHaveURL(new RegExp(`${route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[?#]|$)`))
  await expect(page.locator('.vault')).toBeVisible({ timeout: 15_000 })
}

test('real owner setup boots Home and protects bootstrap credentials', async ({ page }) => {
  let setupBody: Record<string, unknown> | null = null
  page.on('request', (request) => {
    if (request.url().endsWith('/api/auth/setup')) setupBody = request.postDataJSON() as Record<string, unknown>
  })
  await page.goto('/')
  await expect(page).toHaveURL(/\/setup(?:\?|$)/)
  await expect(page.locator('.navbar')).toHaveCount(0)
  await expect(page.locator('#setup-token')).toBeFocused()
  await expect(page.locator('#setup-token-help')).toContainText('NUVYN_SETUP_TOKEN')
  await expect(page.getByRole('button', { name: /logout|sign out/i })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /logout|sign out/i })).toHaveCount(0)

  await page.locator('#setup-token').fill(SETUP_TOKEN)
  await page.getByRole('button', { name: /从迁移包导入|Import from a migration package/ }).click()
  await expect(page.locator('#setup-username')).toHaveCount(0)
  await expect(page.locator('#setup-token')).toBeFocused()
  const picker = page.getByRole('button', { name: /选择文件 加密迁移包|Choose file Encrypted migration package/i })
  const opened = page.waitForEvent('filechooser')
  await picker.press('Enter')
  await (await opened).setFiles({
    name: 'fixture.nuvyn', mimeType: 'application/octet-stream', buffer: Buffer.from('not a migration package'),
  })
  await expect(page.locator('#migration-setup-file-name')).toHaveText('fixture.nuvyn')
  await page.locator('#migration-setup-password').fill('synthetic-package-password')
  const check = page.waitForResponse(r => r.url().endsWith('/api/migration/setup-package'))
  await page.getByRole('button', { name: /验证迁移包|Verify package/ }).click()
  const rejected = await check
  // Vite now configures a workspace by default, so the short package reaches size validation.
  expect(rejected.status()).toBe(413)
  expect(await rejected.json()).toMatchObject({ code: 'invalid-package-size' })
  await expect(page.getByRole('alert')).toContainText(/迁移包大小无效|The package is incomplete/)
  expect(setupBody).toBeNull()
  await page.getByRole('button', { name: /返回创建 Owner|Back to Owner setup/ }).click()
  await expect(page.locator('#setup-token')).toBeFocused()
  await expect(page.locator('#migration-setup-password')).toHaveCount(0)
  await page.locator('#setup-username').fill(OWNER_USERNAME)
  await page.locator('#setup-password').fill(OWNER_PASSWORD)
  await page.locator('#setup-confirm-password').fill('different-password')
  await page.locator('#setup-confirm-password').press('Enter')
  await expect(page.locator('#setup-confirm-error')).toBeVisible()
  await expect(page.locator('#setup-confirm-password')).toBeFocused()
  expect(setupBody).toBeNull()

  await page.locator('#setup-confirm-password').fill(OWNER_PASSWORD)
  await page.locator('.auth-submit').click()
  expect(setupBody).toEqual({
    bootstrapToken: SETUP_TOKEN,
    username: OWNER_USERNAME,
    password: OWNER_PASSWORD,
  })

  await expect(page).toHaveURL('/')
  await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible({ timeout: 15_000 })
  await page.getByTestId('account-button').click()
  await page.getByTestId('account-settings').click()
  const homeSettings = page.locator('.settings-modal')
  await expect(homeSettings.getByTestId('diary-access-policy-switch')).toBeVisible()
  await expect(homeSettings.getByTestId('default-workspace-select')).toHaveCount(0)
  await homeSettings.getByRole('button', { name: /^(关闭|Close)$/ }).click()
  await expect(homeSettings).toHaveCount(0)
  await expect(page).toHaveURL('/')
  await expect(page.locator('.activity-bar [data-testid="account-button"]')).toHaveCount(0)
  await expect(page.locator('.activity-bar .ab-btn-settings')).toHaveCount(0)
  const identityAfterSetup = await page.request.get('/api/vault/identity')
  expect(identityAfterSetup.status()).toBe(200)
  expect((await identityAfterSetup.json()).vaultId).toMatch(/^[0-9a-f]{12}$/)
  expect((await page.request.get('/api/tree')).status()).toBe(200)
  const health = await page.request.get('/api/health')
  expect(await health.json()).toEqual({ ok: true })

  const browserStorage = await page.evaluate(() => ({
    local: { ...localStorage },
    session: { ...sessionStorage },
  }))
  expect(JSON.stringify(browserStorage)).not.toContain(SETUP_TOKEN)
  expect(JSON.stringify(browserStorage)).not.toContain('browser-owner-password-strong-123')
})

test('retired workspace preferences are ignored and Settings keeps Diary privacy', async ({ page }) => {
  await ensureAuthenticatedOwner(page, '/note')
  let loginBody: Record<string, unknown> | null = null
  page.on('request', (request) => {
    if (request.url().endsWith('/api/auth/login')) loginBody = request.postDataJSON() as Record<string, unknown>
  })
  const preferenceKey = await seedRetiredWorkspace(page, 'ledger')
  await page.locator('.navbar [data-testid="account-button"]').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await expect(settings.getByTestId('default-workspace-select')).toHaveCount(0)
  await expect(settings.getByTestId('diary-access-policy-switch')).toBeVisible()
  await settings.getByRole('button', { name: /^(关闭|Close)$/ }).click()
  await expect(settings).toHaveCount(0)

  await expect(page.locator('.nav-logout')).toHaveCount(0)
  const accountButton = page.locator('.navbar [data-testid="account-button"]')
  await expect(accountButton).toBeVisible()
  await accountButton.click()
  const accountMenu = page.locator('[data-testid="account-menu"]')
  await expect(accountMenu).toBeVisible()
  await expect(accountMenu).toContainText(OWNER_USERNAME)
  const accountBox = await accountButton.boundingBox()
  const menuBox = await accountMenu.boundingBox()
  expect(accountBox).not.toBeNull()
  expect(menuBox).not.toBeNull()
  expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(accountBox!.x + accountBox!.width + 1)
  expect(menuBox!.y).toBeGreaterThanOrEqual(accountBox!.y + accountBox!.height - 1)
  await expect(page.locator('[data-testid="account-settings"]')).toBeVisible()
  await accountMenu.locator('[data-testid="account-logout"]').click()
  await expect(page).toHaveURL(/\/login(?:\?|$)/)
  expect((await page.request.get('/api/vault/identity')).status()).toBe(401)
  await expect(page.locator('.navbar')).toHaveCount(0)
  await expect(page.locator('#login-username')).toBeFocused()
  await expect(page.getByRole('button', { name: /logout|sign out/i })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /logout|sign out/i })).toHaveCount(0)

  // A plain login always opens Home.
  await page.goto('/login')

  await page.locator('#login-username').fill(OWNER_USERNAME)
  await page.locator('#login-password').fill('wrong-password')
  await page.locator('.auth-submit').click()
  await expect(page.locator('[role="alert"]')).toContainText(/Invalid username or password\.|用户名或密码错误。?/)
  await expect(page.locator('#login-username')).toBeFocused()

  await signInOwner(page)
  expect(loginBody).toEqual({ username: OWNER_USERNAME, password: OWNER_PASSWORD })
  await expect(page).toHaveURL('/', { timeout: 15_000 })
  await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible({ timeout: 15_000 })
  expect(await page.evaluate(key => localStorage.getItem(key), preferenceKey)).toBeNull()
  expect((await page.request.get('/api/vault/identity')).status()).toBe(200)
  expect((await page.request.get('/api/tree')).status()).toBe(200)

  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible()
  await expect(page.getByTestId('ledger-onboarding')).toHaveCount(0)
})

test('explicit Note links take priority and unsafe redirects use Home', async ({ page }) => {
  await ensureAuthenticatedOwner(page, '/note')
  await seedRetiredWorkspace(page, 'ledger')
  const notePath = `inbox/deep-link-${Date.now()}`
  await createDoc(page.request, notePath, '# Explicit Note destination\n', [])
  const { metadata } = await (await page.request.get('/api/posts/' + notePath)).json()
  const noteRoute = `/note/${metadata.id}`
  const suffix = '?tag=one%26two&tag=three%2Bfour#explicit-note-destination'
  const legacyRoute = `/vault/${notePath}${suffix}`
  const expectDeepLink = async () => {
    await expect(page.locator(`[data-tab-id="${notePath}"]`)).toBeVisible()
    const url = new URL(page.url())
    expect(url.pathname).toBe(noteRoute)
    expect(url.searchParams.getAll('tag')).toEqual(['one&two', 'three+four'])
    expect(url.hash).toBe('#explicit-note-destination')
  }
  const escapedNoteRoute = noteRoute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  await page.goto(noteRoute)
  await expect(page).toHaveURL(new RegExp(`${escapedNoteRoute}(?:[?#]|$)`))
  await expect(page.locator('.vault')).toBeVisible({ timeout: 15_000 })
  await page.goto('/vault')
  await expect(page).toHaveURL(/\/note(?:[/?#]|$)/)
  await page.goto(legacyRoute)
  await expectDeepLink()
  await page.reload()
  await expectDeepLink()
  await page.getByRole('button', { name: /Nuvyn (?:首页|home)/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible()
  await page.goBack()
  await expectDeepLink()
  await page.goForward()
  await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible()

  await logoutFromWorkspace(page)
  await page.goto(legacyRoute)
  await expect(page).toHaveURL(/\/login\?redirect=/)
  expect(new URL(page.url()).searchParams.get('redirect')).toBe(legacyRoute)
  let releaseIdentity!: () => void
  const identityGate = new Promise<void>(resolve => { releaseIdentity = resolve })
  const identityPattern = '**/api/vault/identity'
  await page.route(identityPattern, async route => {
    await identityGate
    await route.continue()
  }, { times: 1 })
  try {
    await signInOwner(page)
    await expect(page.getByRole('button', { name: /正在打开工作区|Opening workspace/i })).toBeDisabled()
    await expect(page.locator('#login-username')).toBeDisabled()
    await expect(page.locator('#login-password')).toHaveValue('')
  } finally {
    releaseIdentity()
  }
  await expectDeepLink()

  await page.goto('/login?redirect=https%3A%2F%2Fevil.example')
  await expect(page).toHaveURL('/')
  await expect(page).not.toHaveURL(/evil\.example/)
  await expect(page.locator('.auth-page')).toHaveCount(0)
  await page.goto(`/setup?redirect=${encodeURIComponent(noteRoute)}`)
  await expect(page).toHaveURL(new RegExp(`${escapedNoteRoute}(?:[?#]|$)`))
  await expect(page.locator('.auth-page')).toHaveCount(0)
})

test('Diary deep link follows the access policy and disabling protection reverifies the password', async ({ page }) => {
  await ensureAuthenticatedOwner(page, '/note')
  await logoutFromWorkspace(page)
  await page.goto('/diary')
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await signInOwner(page)
  await expect(page).toHaveURL(/\/diary(?:$|[?#])/, { timeout: 15_000 })
  await unlockDiary(page)
  await expect(page.locator('.diary-life-calendar')).toBeVisible()
  await page.locator('.navbar [data-testid="account-button"]').click()
  await expect(page.getByTestId('account-lock-diary')).toHaveCount(0)
  await page.keyboard.press('Escape')

  const diaryPassword = 'e2e-diary-access-password-strong-123'
  const persistedPhrase = `Access mode migration ${Date.now()}`
  const persistedDate = await page.evaluate(async (entry) => {
    const { diaryLifeApi } = await import(new URL('/src/lib/diary-life-api.ts', location.href).href)
    const { today } = await diaryLifeApi.dayPolicy(new AbortController().signal)
    const current = await diaryLifeApi.day(today)
    await diaryLifeApi.saveDay(today, { moodId: 'happy', entries: [entry] }, current.version)
    return today
  }, persistedPhrase)

  await setDiaryAccessLock(page, true, diaryPassword)
  await expect(page.locator('.diary-life-calendar')).toHaveCount(0)
  await page.goto('/note')
  await expect(page.locator('.vault')).toBeVisible({ timeout: 15_000 })
  await logoutFromWorkspace(page)
  await page.goto('/diary')
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await signInOwner(page)
  await expect(page).toHaveURL(/\/diary(?:$|[?#])/, { timeout: 15_000 })
  await expect(page.locator('#diary-access-password')).toBeVisible()
  await unlockDiary(page, true)
  expect((await page.context().cookies()).some(cookie => cookie.name.includes('diary_device'))).toBe(true)
  await page.locator('.navbar [data-testid="account-button"]').click()
  await expect(page.getByTestId('account-lock-diary')).toBeVisible()
  await page.keyboard.press('Escape')
  const protectedRead = await page.evaluate(async (date) => {
    const { diaryLifeApi } = await import(new URL('/src/lib/diary-life-api.ts', location.href).href)
    return (await diaryLifeApi.day(date)).day?.entries ?? []
  }, persistedDate)
  expect(protectedRead).toContain(persistedPhrase)

  await page.locator('.navbar [data-testid="account-button"]').click()
  await page.getByTestId('account-settings').click()
  const settings = page.locator('.settings-modal')
  await expect(settings).toBeVisible()
  const policySwitch = settings.getByTestId('diary-access-policy-switch')
  await expect(policySwitch).toHaveAttribute('aria-checked', 'true')
  await policySwitch.click()
  const policyDialog = page.locator('.diary-access-policy-dialog')
  await expect(policyDialog).toBeVisible()
  await expect(policyDialog.locator('#diary-access-policy-confirm')).toHaveCount(0)
  await policyDialog.locator('#diary-access-policy-password').fill('incorrect-current-diary-password')
  await policyDialog.getByRole('button', { name: /^(确认|Confirm)$/ }).click()
  await expect(policyDialog.getByRole('alert')).toContainText(/日记访问密码错误|Diary access password is incorrect/)
  await expect(policySwitch).toHaveAttribute('aria-checked', 'true')
  expect(await (await page.request.get('/api/diary/access/policy')).json()).toEqual({ mode: 'protected' })

  await policyDialog.getByRole('button', { name: /^(取消|Cancel)$/ }).click()
  await expect(policyDialog).toHaveCount(0)
  await expect(policySwitch).toHaveAttribute('aria-checked', 'true')
  await policySwitch.click()
  await expect(policyDialog.locator('#diary-access-policy-password')).toHaveValue('')
  await policyDialog.locator('#diary-access-policy-password').fill(diaryPassword)
  await policyDialog.getByRole('button', { name: /^(确认|Confirm)$/ }).click()
  await expect(policyDialog).toHaveCount(0)
  await expect(policySwitch).toHaveAttribute('aria-checked', 'false')
  expect(await (await page.request.get('/api/diary/access/policy')).json()).toEqual({ mode: 'standard' })
  expect((await page.context().cookies()).some(cookie => cookie.name.includes('diary_device'))).toBe(false)
  await settings.getByRole('button', { name: /^(关闭|Close)$/ }).click()
  await expect(settings).toHaveCount(0)
  await logoutFromWorkspace(page)
  await page.goto('/diary')
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await signInOwner(page)
  await expect(page).toHaveURL(/\/diary(?:$|[?#])/, { timeout: 15_000 })
  await expect(page.locator('#diary-access-password')).toHaveCount(0)
  await expect(page.locator('.diary-life-calendar')).toBeVisible()
  const standardRead = await page.evaluate(async (date) => {
    const { diaryLifeApi } = await import(new URL('/src/lib/diary-life-api.ts', location.href).href)
    return (await diaryLifeApi.day(date)).day?.entries ?? []
  }, persistedDate)
  expect(standardRead).toContain(persistedPhrase)

  await page.locator('.nav-search').click()
  await page.locator('.palette-input input').fill(persistedPhrase)
  await expect(page.getByRole('option').filter({ hasText: persistedPhrase })).toBeVisible()
  await page.keyboard.press('Escape')

  // Check the exact navigation that exhausted the original combined test.
  await page.goto('/note')
  await expect(page.locator('.vault')).toBeVisible()
})

test('a second browser loses Standard Diary access after protection is enabled', async ({ page, browser, baseURL }) => {
  await ensureAuthenticatedOwner(page, '/note')
  const password = 'e2e-diary-access-password-strong-123'
  await page.goto('/diary')
  await unlockDiary(page)
  await setDiaryAccessLock(page, false, password)
  const other = await browser.newContext({ baseURL })
  try {
    const diary = await other.newPage()
    await diary.goto('/diary')
    await expect(diary.locator('#login-username')).toBeVisible()
    await signInOwner(diary)
    await expect(diary.locator('.diary-life-calendar')).toBeVisible()
    const capability = await diary.evaluate(async () => {
      const module = await import(new URL('/src/lib/diary-capability.ts', location.href).href)
      return module.getDiaryCapability() as string
    })
    expect(capability).toBeTruthy()
    const headers = { 'X-Nuvyn-Diary-Capability': capability }
    const policyPath = '/api/diary/life/day-policy'
    const authorized = await diary.request.get(policyPath, { headers })
    expect(authorized.ok(), await authorized.text()).toBe(true)

    await setDiaryAccessLock(page, true, password)
    expect((await diary.request.get(policyPath, { headers })).status()).toBe(423)
    // Reconcile on focus, without a reload or relying on the private request
    // above to notify this page's in-memory session coordinator.
    await diary.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(diary.locator('.diary-life-calendar')).toHaveCount(0)
    await expect(diary.getByRole('button', { name: /解锁日程|Unlock Diary/ })).toBeVisible()
  } finally {
    await other.close()
    const policy = await page.request.get('/api/diary/access/policy')
    if ((await policy.json()).mode === 'protected') await setDiaryAccessLock(page, false, password)
  }
})

test('Board deep links survive login while root opens Home', async ({ page }) => {
  await ensureAuthenticatedOwner(page, '/note')
  await seedRetiredWorkspace(page, 'board')
  await logoutFromWorkspace(page)
  await page.goto('/board')
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await signInOwner(page)
  await expect(page).toHaveURL(/\/board(?:$|[?#])/, { timeout: 15_000 })
  await expect(page.getByTestId('board-home')).toBeVisible({ timeout: 15_000 })
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: 'HOME', exact: true })).toBeVisible()

  await logoutFromWorkspace(page)
  await page.goto('/')
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await signInOwner(page)
  await expect(page).toHaveURL('/', { timeout: 15_000 })
})

test('real revoked session preserves a browser draft through expiry, login, and recovery', async ({
  page,
  context,
}) => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  const documentPath = `inbox/phase7-expiry-${suffix}`
  const originalBody = `# Phase 7 expiry ${suffix}\n\nSaved before expiry.\n`
  const dirtyMarker = `PHASE7_EXPIRY_DRAFT_${suffix}`

  // Start with a clean browser recovery database while keeping the isolated
  // server's real auth database available to the test-side session helper.
  await page.goto('/__markdown-test?mode=reading')
  await clearDraftDatabase(page)
  await ensureAuthenticatedOwner(page, '/note')

  await createDoc(page.request, documentPath, originalBody, [])
  const { metadata } = await (await page.request.get('/api/posts/' + documentPath)).json()
  const originalRoute = `/note/${metadata.id}`
  await reloadApp(page)
  await openDoc(page, documentPath)
  const serverBefore = await (await page.request.get(`/api/posts/${documentPath}`)).json() as { raw: string }
  expect(serverBefore.raw).toBe(originalBody)

  let saveRequests = 0
  let expiryObserved = false
  let postExpirySaveRequests = 0
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (request.method() !== 'PUT' || url.pathname !== `/api/posts/${documentPath}`) return
    saveRequests += 1
    if (expiryObserved) postExpirySaveRequests += 1
  })
  await interceptAutosaveAborted(page, documentPath)
  await setEditorContent(page, dirtyMarker)
  await expect(page.locator('.editor-pane .monaco-editor .view-lines').first())
    .toContainText(dirtyMarker)
  await expect.poll(() => draftRowCount(page, dirtyMarker), { timeout: 15_000 })
    .toBeGreaterThanOrEqual(1)

  const cookiesBeforeRevoke = await context.cookies()
  const activeCookie = cookiesBeforeRevoke.find((cookie) => (
    cookie.name === 'nuvyn_session' || cookie.name === '__Host-nuvyn_session'
  ))
  expect(activeCookie?.value).toBeTruthy()
  const unaffectedSessionId = createAdditionalOwnerSession()
  const { sessionId } = await revokeCurrentBrowserSession(context)
  expect(sessionId).toBeGreaterThan(0)
  expect(readSessionRevokedAt(sessionId)).not.toBeNull()
  expect(readSessionRevokedAt(unaffectedSessionId)).toBeNull()
  // The browser keeps the HttpOnly cookie; the next protected request must
  // be rejected because its server-side row is now revoked.
  const cookiesAfterRevoke = await context.cookies()
  expect(cookiesAfterRevoke.some((cookie) => cookie.name === activeCookie?.name
    && cookie.value === activeCookie.value)).toBe(true)

  // Read the real protected response before authFetch redirects the document;
  // Chromium can discard Network.getResponseBody after that navigation.
  let observeProtectedResponse!: (value: { status: number; body: { code?: string } }) => void
  const protectedResponsePromise = new Promise<{ status: number; body: { code?: string } }>((resolve) => {
    observeProtectedResponse = resolve
  })
  await page.route('**/api/metadata/migration', async (route) => {
    const response = await route.fetch()
    const body = await response.json() as { code?: string }
    observeProtectedResponse({ status: response.status(), body })
    await route.fulfill({ response })
  })
  await page.locator('.navbar [data-testid="account-button"]').click()
  await page.locator('[data-testid="account-settings"]').click()
  const protectedResponse = await protectedResponsePromise
  expect(protectedResponse.status).toBe(401)
  expect(protectedResponse.body.code).toBe('auth-session-required')
  expiryObserved = true
  const savesAtExpiry = saveRequests

  await expect(page).toHaveURL(/\/login\?reason=expired&redirect=/, { timeout: 15_000 })
  const loginUrl = new URL(page.url())
  expect(loginUrl.searchParams.get('reason')).toBe('expired')
  expect(loginUrl.searchParams.get('redirect')).toBe(originalRoute)
  await expect(page.locator('.n-message--info-type')).toContainText(/session expired/i)

  // Read the persistent recovery record while the workspace is gone. This
  // proves the transition flushed IndexedDB rather than merely leaving text
  // in the unmounted Monaco buffer.
  await expect.poll(() => draftRowCount(page, dirtyMarker), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(1)
  expect(postExpirySaveRequests).toBe(0)
  expect(saveRequests).toBe(savesAtExpiry)

  await page.locator('#login-username').fill(OWNER_USERNAME)
  await page.locator('#login-password').fill(OWNER_PASSWORD)
  await page.locator('.auth-submit').click()
  await expect(page).toHaveURL(new RegExp(`${originalRoute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[?#]|$)`), {
    timeout: 15_000,
  })
  await expect(page.locator('.vault')).toBeVisible({ timeout: 15_000 })
  const identityAfterRelogin = await page.request.get('/api/vault/identity')
  expect(identityAfterRelogin.status()).toBe(200)
  expect((await identityAfterRelogin.json()).vaultId).toMatch(/^[0-9a-f]{12}$/)
  await expect(page.locator('.editor-pane .monaco-editor .view-lines').first())
    .toContainText(dirtyMarker, { timeout: 15_000 })

  const serverAfter = await (await page.request.get(`/api/posts/${documentPath}`)).json() as { raw: string }
  expect(serverAfter.raw).toBe(originalBody)
  expect(postExpirySaveRequests).toBe(0)
})
