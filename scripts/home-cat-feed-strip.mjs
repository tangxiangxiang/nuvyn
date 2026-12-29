// Pack the owner's two JPEG animation strips offline using the project's Playwright.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const [, , kibble, fish, destination = 'src/features/home/cat-assets'] = process.argv
if (!kibble || !fish) throw new Error('Expected FOOD.jpg FISH.jpg [OUTPUT_DIR]')
const sheets = await Promise.all([kibble, fish].map(file => readFile(file, 'base64')))
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const sprites = await page.evaluate(async sources => {
    // The last three dips belong before the final head lift. Skip the broken
    // ear frames. Register each pose to the dish, not its changing silhouette.
    const centers = [274, 576, 877, 2080, 2381, 2681, 4186, 4486, 4787, 2982, 3283, 3585, 3886]
    const strip = document.createElement('canvas')
    strip.width = centers.length * 192
    strip.height = 96
    const slots = strip.getContext('2d')
    slots.imageSmoothingQuality = 'high'
    const assets = {}
    for (const [index, source] of sources.entries()) {
      const sheet = new Image()
      sheet.src = 'data:image/jpeg;base64,' + source
      await sheet.decode()
      if (sheet.width !== 4914 || sheet.height !== 768) throw new Error('Unexpected feeding strip')
      const cell = new OffscreenCanvas(300, 300)
      const ctx = cell.getContext('2d', { willReadFrequently: true })
      for (const [frame, center] of centers.entries()) {
        // Both sheets share the same cat. The first has an unobstructed dish.
        ctx.drawImage(sheet, center - 219, 226, 300, 300, 0, 0, 300, 300)
        const pixels = ctx.getImageData(0, 0, 300, 300)
        const data = pixels.data
        const dish = new ImageData(300, 300)
        for (let i = 0; i < data.length; i += 4) {
          const x = (i / 4) % 300 - 219
          const y = Math.floor(i / 1200) + 226
          // Use the light JPEG matte as transparency. Retain eye highlights.
          const light = Math.min(data[i], data[i + 1], data[i + 2])
          if (light > 180 && !(x > -49 && x < 34 && y > 302 && y < 427 && light < 226)) {
            data[i + 3] = (221 - light) * 6
          }
          if (y < 452 || x < (y < 469 ? -26 - (y - 452) * 2 : -60)) continue
          if (frame === 0) dish.data.set(data.subarray(i, i + 4), i)
          // Only the lowered chin and tongue can cross the back rim.
          const licking = frame === 2 || frame === 4 || frame === 8
          if (!licking || !((y < 465 && x < 28 && x > -42) ||
              (x > -19 && x < 7 && y < 484 && data[i + 1] < 140))) data[i + 3] = 0
        }
        if (frame === 0) {
          ctx.putImageData(dish, 0, 0)
          const bowl = document.createElement('canvas')
          bowl.width = 44
          bowl.height = 24
          const bowlCtx = bowl.getContext('2d')
          bowlCtx.imageSmoothingQuality = 'high'
          bowlCtx.drawImage(cell, 150, 225, 138, 75, 0, 0, 44, 24)
          assets[index ? 'bowl-fish.webp' : 'bowl.webp'] = bowl.toDataURL('image/webp', 1)
        }
        if (index) break
        ctx.putImageData(pixels, 0, 0)
        slots.drawImage(cell, frame * 192 + 64, 0, 96, 96)
      }
    }
    assets['feed.png'] = strip.toDataURL()
    return assets
  }, sheets)
  for (const [name, data] of Object.entries(sprites)) {
    await writeFile(join(destination, name), Buffer.from(data.split(',')[1], 'base64'))
  }
} finally {
  await browser.close()
}
