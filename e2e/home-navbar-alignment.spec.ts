import { expect, test } from './fixtures/auth'
import { selectWorkspace, type WorkspaceName } from './helpers/workspace-navigation'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' })

for (const theme of ['light', 'dark'] as const) {
  test(`Home and all workspace brands align across desktop sizes in ${theme}`, async ({ page, request, baseURL }, info) => {
    const init = await request.post('/api/diary/access/initialize', { headers: { Origin: baseURL! } })
    expect(init.ok(), await init.text()).toBe(true)
    await page.addInitScript(value => localStorage.setItem('nuvyn.theme', value), theme)
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    for (const [width, height] of [[1024,900], [1280,800], [1440,900], [1920,1080], [2560,1440]]) {
      await page.setViewportSize({ width: width!, height: height! })
      const metrics = () => page.locator('.navbar').evaluate(el => {
        const rect = (selector: string) => {
          const { x, y, width, height } = el.querySelector(selector)!.getBoundingClientRect()
          return { x, y, width, height }
        }
        const logo = el.querySelector('.brand-logo')!
        const folder = document.querySelector('.activity-bar .ab-btn .ab-btn-icon')?.getBoundingClientRect()
        return {
          navbar: el.getBoundingClientRect().height,
          logo: rect('.brand-logo'),
          wordmark: rect('.brand-wordmark'),
          transform: getComputedStyle(logo).transform,
          folderCenter: folder ? folder.x + folder.width / 2 : null,
        }
      })
      await expect(page.getByTestId('mobile-workspace-selector')).toHaveText('首页')
      const home = await metrics()
      expect(home.logo).toEqual({ x: width! >= 1200 ? 8.5 : 10, y: 6, width: 24, height: 24 })
      expect(home.wordmark.x).toBe(40)
      expect(home.navbar).toBe(37)
      expect(home.transform).toBe('none')
      console.log('NAV_AFTER', theme, width, '/', JSON.stringify(home))
      if (width === 1440) await page.locator('.navbar').screenshot({ path: info.outputPath('home-after.png') })
      for (const workspace of ['note', 'diary', 'ledger', 'board'] as WorkspaceName[]) {
        await selectWorkspace(page, workspace)
        await expect(page).toHaveURL(new RegExp('/' + workspace + '(?:[/?#]|$)'))
        const actual = await metrics()
        expect(actual.logo, `${workspace} at ${width}`).toEqual(home.logo)
        expect(actual.wordmark).toEqual(home.wordmark)
        expect(actual.navbar).toBe(home.navbar)
        expect(actual.transform).toBe('none')
        if (workspace === 'note' && width! >= 1200) expect(actual.folderCenter).toBe(home.logo.x + home.logo.width / 2)
        console.log('NAV_AFTER', theme, width, workspace, JSON.stringify(actual))
        if (width === 1440 && workspace === 'note') await page.locator('.navbar').screenshot({ path: info.outputPath('note-after.png') })
      }
      await page.locator('.navbar .brand').click()
      await expect(page.getByTestId('mobile-workspace-selector')).toHaveText('首页')
      expect((await metrics()).logo).toEqual(home.logo)
    }
  })
}
