const assert = require('node:assert/strict')
const { mkdir } = require('node:fs/promises')
const path = require('node:path')
const { chromium } = require('playwright')

const base = 'http://127.0.0.1:4173'
const output = path.resolve('output/playwright/image-upload-413')
const limit = 1024 * 1024

async function main() {
  const home = process.env.IMAGE_TEST_CODEX_HOME
  assert.ok(home && path.resolve(home).startsWith('/tmp/'), 'Use a disposable /tmp CODEX_HOME')
  assert.equal((await (await fetch(base + '/codex-api/runtime-info')).json()).data.codex.home, home)
  await mkdir(output, { recursive: true })
  const browser = await chromium.launch({ executablePath: process.env.IMAGE_TEST_BROWSER || '/usr/bin/google-chrome-stable' })
  try {
    for (const [theme, width, height] of [['light', 1440, 900], ['dark', 375, 812], ['dark', 768, 1024]]) {
      const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme, serviceWorkers: 'block' })
      try {
        await page.addInitScript(theme => {
          localStorage.setItem('codex-web-local.dark-mode.v1', theme)
          localStorage.setItem('codex-web-local.ui-language.v1', 'zh-CN')
        }, theme)
        const original = Buffer.from(await page.evaluate(() => {
          const canvas = document.createElement('canvas')
          canvas.width = 2400
          canvas.height = 1200
          const ctx = canvas.getContext('2d')
          const pixels = ctx.createImageData(canvas.width, canvas.height)
          let seed = 1
          for (let offset = 0; offset < pixels.data.length; offset += 4) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
            pixels.data.set([seed >>> 24, (seed >>> 16) & 255, (seed >>> 8) & 255, 255], offset)
          }
          ctx.putImageData(pixels, 0, 0)
          return canvas.toDataURL('image/png').split(',')[1]
        }), 'base64')
        assert.ok(original.length > limit)
        const requests = []
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.route('**/codex-api/upload-file', async route => {
          const size = route.request().postDataBuffer().length
          requests.push(size)
          if (size > limit) await route.fulfill({ status: 413, contentType: 'text/html', body: '<h1>Request Entity Too Large</h1>' })
          else await route.continue()
        })
        const file = { name: 'synthetic.png', mimeType: 'image/png', buffer: original }
        await page.goto(base + '/#/', { waitUntil: 'domcontentloaded' })
        const composer = page.locator('.thread-composer').first()
        const draft = composer.locator('textarea').first()
        const feedback = composer.locator('.thread-composer-upload-feedback')
        await draft.fill('草稿保留')
        await composer.locator('input[type=file]:not([accept]):not([webkitdirectory])').setInputFiles(file)
        await feedback.filter({ hasText: 'HTTP 413' }).waitFor()
        assert.match(await feedback.innerText(), /synthetic\.png/)
        assert.equal(await composer.locator('.thread-composer-attachment-preview').count(), 0)
        assert.equal(await draft.inputValue(), '草稿保留')
        await page.waitForTimeout(2200)
        await composer.screenshot({ path: path.join(output, `rejected-${theme}-${width}.png`) })
        assert.equal(requests.length, 1)
        await composer.getByRole('button', { name: '添加图片和文件', exact: true }).click()
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser'),
          page.getByRole('button', { name: '缩小图片后上传（JPEG 副本）' }).click(),
        ])
        await chooser.setFiles(file)
        const image = composer.locator('.thread-composer-attachment-image')
        await image.waitFor()
        await image.evaluate(element => element.decode())
        assert.equal(await image.getAttribute('alt'), 'synthetic-small.jpg')
        const dimensions = await image.evaluate(element => [element.naturalWidth, element.naturalHeight])
        assert.deepEqual(dimensions, [1600, 800])
        assert.equal(await draft.inputValue(), '草稿保留')
        assert.equal(requests.length, 2)
        assert.ok(requests[1] <= limit)
        assert.equal(await feedback.count(), 0)
        assert.deepEqual(errors, [])
        await page.waitForTimeout(2200)
        await composer.screenshot({ path: path.join(output, `attached-${theme}-${width}.png`) })
        console.log(JSON.stringify({ base, theme, width, height, multipartBytes: requests, dimensions }))
      } finally {
        await page.close()
      }
    }
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
