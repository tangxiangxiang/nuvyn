import { devices, type PlaywrightTestConfig } from '@playwright/test'

// Diary exercises access policies and creates recurring events that would
// otherwise change the initial lock state and counts in Home and Projects.
const diary = '**/diary-*.spec.ts'
const baseURL = 'http://127.0.0.1:4179'
const desktop = devices['Desktop Chrome']

export const applicationProjects = (excluded: string[]) => [
  { name: 'chromium', testIgnore: [...excluded, diary], use: desktop },
  { name: 'diary', testMatch: diary, use: { ...desktop, baseURL } },
]

export const diaryServer = {
  command: `"${process.execPath}" scripts/start-draft-e2e.mjs 4179 --fresh`,
  env: { NUVYN_PUBLIC_ORIGIN: baseURL },
  url: baseURL + '/__markdown-test?mode=reading',
  reuseExistingServer: false,
  gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
} satisfies PlaywrightTestConfig['webServer']
