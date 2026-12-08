import { webkit } from 'playwright'

const browser = await webkit.launch()
const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: 2 })
const problems = []
page.on('console', (msg) => {
  if (msg.type() === 'error') problems.push(msg.text())
})
page.on('pageerror', (err) => problems.push(String(err)))
await page.goto('http://localhost:5180/lab-mouth/index.html', { waitUntil: 'load' })
await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 })
for (const open of [0.25, 0.6, 1]) {
  await page.evaluate((v) => {
    window.__force = { open: v }
  }, open)
  await page.waitForTimeout(200)
  await page.locator('.wrap').screenshot({ path: `/tmp/lab-${open}.png` })
}
console.log(JSON.stringify({ problems }, null, 1))
await browser.close()
