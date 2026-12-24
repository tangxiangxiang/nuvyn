import { randomUUID } from 'node:crypto'
import { expect, test } from './fixtures/auth'
import { deleteBoardIfExists } from './helpers/board'

test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

test('Project Board gallery sizes thumbnails in three stable columns and defers asset loads to its tab', async ({ page, request }, testInfo) => {
  test.setTimeout(75_000)
  const name = 'MES 白板示例'
  const response = await request.post('/api/projects', { data: { name, description: '工作项目', pinned: true } })
  expect(response.status()).toBe(201)
  const id = (await response.json()).project.id
  const project = '/api/projects/' + id
  const boards: string[] = [], assets = new Set<string>()
  const boardTitles = ['生产数据模型', 'OEE 指标分析', '系统架构设计', 'MES 数据采集流程']
  const createBoard = async (title: string, thumbnail?: number) => {
    const created = await request.post('/api/board', { data: { title, folderId: null } })
    expect(created.status(), await created.text()).toBe(201)
    const board = (await created.json()).metadata.id as string
    boards.push(board)
    if (thumbnail !== undefined) {
      // Distinct, illustrative test thumbnail assets; the existing compact
      // Board regression exercises the editor's actual thumbnail generation.
      const data = await page.evaluate(index => {
        const canvas = document.createElement('canvas')
        canvas.width = 640; canvas.height = 360
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = '#f8f9fa'; ctx.fillRect(0, 0, 640, 360)
        const box = (x: number, y: number, w: number, h: number, title: string, color = '#dce9f7') => {
          ctx.beginPath(); ctx.roundRect(x,y,w,h,5); ctx.fillStyle = color; ctx.fill(); ctx.strokeStyle = '#91a9be'; ctx.lineWidth = 1.5; ctx.stroke()
          ctx.fillStyle = '#34465a'; ctx.font = '16px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(title, x+w/2,y+h/2+5)
        }
        const line = (x: number,y: number,X: number,Y: number) => {
          ctx.strokeStyle = '#8699ab'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(X,Y); ctx.stroke()
        }
        if (index === 0) {
          line(235,117,405,117); line(160,154,320,228); line(480,154,320,228)
          box(85,72,150,82,'device'); box(405,72,150,82,'order'); box(245,228,150,68,'production_log','#e7eee0')
        } else if (index === 1) {
          for (let i = 0; i < 5; i++) {
            const h = [90,145,115,200,175][i]!
            box(90+i*95,285-h,48,h,'')
          }
          line(58,285,570,285)
        } else if (index === 2) {
          line(320,96,320,139); line(132,139,508,139); line(132,139,132,191); line(320,139,320,191); line(508,139,508,191)
          box(232,40,176,56,'MES 应用服务')
          box(60,191,145,55,'设备连接'); box(247,191,145,55,'业务处理'); box(435,191,145,55,'监控告警')
          for (const [i,title] of ['MQTT','数据库','指标服务'].entries()) { line(132+i*188,246,132+i*188,280); box(60+i*188,280,145,43,title,'#e7eee0') }
        } else {
          for (const [i,title] of ['设备上报','消息接收','数据校验','入库处理'].entries()) {
            if (i > 0) line(205,54+(i-1)*76+45,205,54+i*76)
            box(128,54+i*76,154,45,title,i===2?'#f9edbd':'#dce9f7')
          }
          line(282,225,445,225); box(445,204,145,45,'异常记录','#e7eee0')
        }
        return canvas.toDataURL('image/png').split(',')[1]!
      }, thumbnail)
      const asset = randomUUID()
      const upload = await request.put('/api/assets/' + asset, { headers: { 'Content-Type': 'image/png' }, data: Buffer.from(data,'base64') })
      expect(upload.ok(), await upload.text()).toBe(true)
      assets.add(asset)
      const attach = await request.put('/api/board/' + board + '/thumbnail', { data: { assetId: asset } })
      expect(attach.ok(), await attach.text()).toBe(true)
    }
    expect((await request.put(project + '/references/board/' + board)).status()).toBe(204)
    return board
  }
  try {
    await page.goto('/')
    const first = await createBoard(boardTitles[0]!, 0)
    let requests = 0, sceneRequests = 0
    await page.route('**/api/assets/**', route => {
      if (assets.has(new URL(route.request().url()).pathname.split('/').at(-1)!)) requests++
      return route.continue()
    })
    page.on('request', event => {
      if (event.method() === 'GET' && boards.some(board => new URL(event.url()).pathname === '/api/board/' + board)) sceneRequests++
    })
    await page.goto('/')
    const dialog = page.getByRole('dialog', { name: '项目详情', exact: true })
    const card = page.getByRole('link', { name, exact: true })
    const tabs = dialog.getByRole('navigation', { name: '项目分类' })
    const boardTab = tabs.getByRole('button', { name: /^白板/ })
    const gallery = dialog.locator('.project-boards')
    const cards = gallery.locator('.project-board-card')
    const open = async () => {
      await card.click()
      await boardTab.click()
    }
    await open()
    await expect(cards).toHaveCount(1)
    await expect.poll(() => gallery.locator('img').first().evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
    const singleWidth = (await cards.first().boundingBox())!.width
    const galleryWidth = (await gallery.boundingBox())!.width
    expect(singleWidth).toBeLessThan(galleryWidth / 2)
    await expect(dialog.getByRole('region', { name: '白板', exact: true }).getByRole('heading')).toHaveCount(0)
    await expect(dialog.locator('.project-actions').getByRole('button', { name: '关联内容', exact: true })).toBeVisible()
    await page.screenshot({path:testInfo.outputPath('project-board-single.png'),animations:'disabled'})
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    for (const [i,title] of boardTitles.slice(1).entries()) await createBoard(title,i+1)
    const before = requests
    await page.goto('/')
    await card.click()
    await expect(dialog.locator('.project-grid--all [data-project-group=board] .project-row')).toHaveCount(4)
    await expect(gallery).toHaveCount(0)
    expect(requests).toBe(before)
    expect(sceneRequests).toBe(0)
    await boardTab.click()
    await expect(cards).toHaveCount(4)
    await expect.poll(() => gallery.locator('img').evaluateAll(elements => elements.every(el => (el as HTMLImageElement).naturalWidth > 0))).toBe(true)
    const rects = await cards.evaluateAll(elements => elements.map(el => {
      const r=el.getBoundingClientRect();return { x:r.x,y:r.y,w:r.width,h:r.height }
    }))
    expect(rects[0]!.y).toBe(rects[2]!.y)
    expect(rects[3]!.y).toBeGreaterThan(rects[0]!.y)
    expect(Math.abs(rects[0]!.w - singleWidth)).toBeLessThan(1)
    expect(rects.every(r => Math.abs(r.w-rects[0]!.w)<1 && Math.abs(r.h-rects[0]!.h)<1)).toBe(true)
    const preview = (await gallery.locator('.project-board-image').first().boundingBox())!
    expect(preview.width/preview.height).toBeCloseTo(16/9, 1)
    await expect(gallery.locator('time')).toHaveCount(4)
    await expect(cards.nth(3)).toBeInViewport({ ratio: 1 })
    await expect(gallery.getByRole('link', { name: boardTitles[0], exact: true })).toHaveAttribute('href','/board/'+first)
    expect(sceneRequests).toBe(0)
    await page.mouse.move(4,4)
    await page.screenshot({path:testInfo.outputPath('project-board-gallery-light.png'),animations:'disabled'})
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    if (await page.locator('html').getAttribute('data-theme') !== 'dark') await page.locator('.theme-toggle').click()
    await open()
    await expect(cards).toHaveCount(4)
    await expect.poll(() => gallery.locator('img').evaluateAll(elements => elements.every(el => (el as HTMLImageElement).naturalWidth > 0))).toBe(true)
    await page.screenshot({path:testInfo.outputPath('project-board-gallery-dark.png'),animations:'disabled'})
    await page.setViewportSize({width:1024,height:800})
    await expect.poll(() => gallery.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2)
    await page.setViewportSize({width:1440,height:900})
    await dialog.getByRole('button', { name: '关闭项目', exact: true }).click()
    for (let i=0;i<6;i++) await createBoard('更多白板 '+(i+1))
    await page.goto('/')
    await open()
    await expect(cards).toHaveCount(10)
    await expect.poll(() => gallery.evaluate(el => el.scrollHeight-el.clientHeight)).toBeGreaterThan(0)
    const outerBefore=await dialog.locator('.project-scroll').evaluate(el=>el.scrollTop)
    await gallery.hover()
    await page.mouse.wheel(0,700)
    await expect.poll(() => gallery.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    expect(await dialog.locator('.project-scroll').evaluate(el=>el.scrollTop)).toBe(outerBefore)
    await gallery.focus()
    await page.keyboard.press('End')
    await expect.poll(() => gallery.evaluate(el => el.scrollHeight-el.clientHeight-el.scrollTop)).toBeLessThanOrEqual(1)
    const unlink=gallery.getByRole('button',{name:'解除关联: '+boardTitles[0],exact:true})
    await unlink.focus()
    await expect(unlink).toHaveCSS('opacity','1')
    await unlink.click()
    await expect(cards).toHaveCount(9)
    expect((await request.get('/api/board/'+first)).ok()).toBe(true)
    await gallery.getByRole('link', { name: boardTitles[3], exact: true }).click()
    await expect(page).toHaveURL('/board/' + boards[3])
  } finally {
    await request.delete(project)
    for (const board of boards) await deleteBoardIfExists(request,board)
    for (const asset of assets) await request.delete('/api/assets/'+asset+'/unreferenced')
  }
})
