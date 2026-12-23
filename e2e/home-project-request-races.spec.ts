import { expect, test } from './fixtures/auth'
import { selectWorkspace } from './helpers/workspace-navigation'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Home and all-projects coordinate cancelled and out-of-order reads through pin, delete and navigation', async ({ page, request }) => {
  const created: string[] = []
  const releases: (() => void)[] = []
  const home = page.getByRole('region', { name: '项目', exact: true })
  const all = home.getByRole('link', { name: '全部项目' })
  const list = page.getByRole('dialog', { name: '全部项目' })
  const detail = page.getByRole('dialog', { name: '项目详情' })
  const pathname = '/api/projects/home'
  const nextHold = (scope: 'pinned' | 'all') => {
    const captured = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const done = Promise.withResolvers<void>()
    releases.push(release.resolve)
    const matcher = (url: URL) => url.pathname === pathname && (url.searchParams.get('scope') === 'all') === (scope === 'all')
    const install = page.route(matcher, async route => {
      try {
        const old = await route.fetch()
        captured.resolve()
        await release.promise
        await route.fulfill({ response: old }).catch(() => {})
      } finally { done.resolve() }
    }, { times: 1 })
    return { captured: captured.promise, release: release.resolve, done: done.promise, install }
  }
  const closeList = async () => {
    await list.getByRole('button', { name: '关闭全部项目' }).click()
    await expect(list).toBeHidden()
  }
  const openList = async () => {
    await all.click()
    await expect(list).toBeVisible()
  }
  try {
    for (const [name,pinned] of [['竞争项目甲',true],['竞争项目乙',true],['普通项目丙',false]] as const) {
      const result = await request.post('/api/projects', { data: { name, pinned } })
      expect(result.status(), await result.text()).toBe(201)
      created.push((await result.json()).project.id)
    }
    const pinned = nextHold('pinned')
    await pinned.install
    await page.goto('/')
    await pinned.captured
    const firstAll = nextHold('all')
    await firstAll.install
    await openList()
    await firstAll.captured
    await closeList()
    await openList()
    await expect(list.getByRole('link', {name:'普通项目丙'})).toBeVisible()
    pinned.release(); firstAll.release()
    await Promise.all([pinned.done, firstAll.done])
    await expect(list.getByRole('link', {name:'普通项目丙'})).toBeVisible()
    await expect(home.getByRole('link', {name:'竞争项目甲'})).toHaveCount(1)
    await closeList()

    // A cached list remains readable during a refresh but cannot open a stale editor.
    const stalePin = nextHold('all')
    await stalePin.install
    await openList()
    await stalePin.captured
    await list.getByRole('link',{name:'竞争项目甲'}).click()
    await expect(detail).toBeHidden()
    await closeList()
    await home.getByRole('link',{name:'竞争项目甲'}).click()
    await expect(detail.getByRole('heading',{name:'竞争项目甲'})).toBeVisible()
    await detail.getByRole('button',{name:'取消置顶',exact:true}).click()
    await expect(detail.getByRole('button',{name:'置顶',exact:true})).toBeVisible()
    await detail.getByRole('button',{name:'关闭项目'}).click()
    await expect(detail).toBeHidden()
    await expect(home.getByRole('link',{name:'竞争项目甲'})).toHaveCount(0)
    stalePin.release()
    await stalePin.done
    await openList()
    await expect(list.getByRole('link',{name:'竞争项目甲'})).toBeVisible()
    await expect(list.getByRole('link',{name:'普通项目丙'})).toBeVisible()
    await closeList()

    const staleDelete = nextHold('all')
    await staleDelete.install
    await openList()
    await staleDelete.captured
    await closeList()
    await home.getByRole('link',{name:'竞争项目乙'}).click()
    await expect(detail.getByRole('heading',{name:'竞争项目乙'})).toBeVisible()
    await detail.getByRole('button',{name:'删除项目'}).click()
    await page.getByRole('button',{name:'确定',exact:true}).click()
    await expect(detail).toBeHidden()
    await expect(home.getByRole('link',{name:'竞争项目乙'})).toHaveCount(0)
    staleDelete.release()
    await staleDelete.done
    await openList()
    await expect(list.getByRole('link',{name:'普通项目丙'})).toBeVisible()
    await expect(list.getByRole('link',{name:'竞争项目乙'})).toHaveCount(0)
    await closeList()

    const staleUnmount = nextHold('all')
    await staleUnmount.install
    await openList()
    await staleUnmount.captured
    await closeList()
    await selectWorkspace(page,'ledger')
    await expect(home).toHaveCount(0)
    staleUnmount.release()
    await staleUnmount.done
    await page.locator('.navbar .brand').click()
    await expect(home.getByText('暂无置顶项目')).toBeVisible()
    await openList()
    await expect(list.getByRole('link',{name:'普通项目丙'})).toBeVisible()
    await expect(list.getByRole('link',{name:'竞争项目乙'})).toHaveCount(0)
  } finally {
    for (const release of releases) release()
    for (const id of created) await request.delete('/api/projects/' + id)
  }
})
