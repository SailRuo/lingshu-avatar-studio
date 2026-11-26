/**
 * Record the 2.5D demo choreography to docs/previews/2.5d-demo.mp4
 */
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { access, mkdir, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'docs/previews')
const tmpDir = path.join(outDir, '_record-tmp')
const finalMp4 = path.join(outDir, '2.5d-demo.mp4')
const url = 'http://127.0.0.1:5180/#/demo/record'

await mkdir(tmpDir, { recursive: true })
await rm(tmpDir, { recursive: true, force: true })
await mkdir(tmpDir, { recursive: true })

const browser = await chromium.launch({
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required'],
  ...(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {}),
})
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 1,
  recordVideo: { dir: tmpDir, size: { width: 1280, height: 720 } },
})
const page = await context.newPage()
page.setDefaultTimeout(180_000)

const clock0 = Date.now()
console.log('[record] open', url)
await page.goto(url, { waitUntil: 'networkidle' })
await page.waitForFunction(() => window.__demoDone === true, null, { timeout: 180_000 })
const speechWall = await page.evaluate(() => window.__speechWall || 0)
const speechDelay = Math.max(0, speechWall - clock0) / 1000
console.log('[record] choreography done, speech at', speechDelay.toFixed(2), 's')
await page.waitForTimeout(400)

await context.close()
await browser.close()

const files = (await readdir(tmpDir)).filter((f) => f.endsWith('.webm'))
if (!files.length) throw new Error('Playwright did not write a webm')
const webm = path.join(tmpDir, files[0])
const staged = path.join(outDir, '2.5d-demo.webm')
await rename(webm, staged)
await rm(tmpDir, { recursive: true, force: true })

const speechMp3 = path.join(root, 'public/demo-pack/speech.mp3')
let hasSpeech = false
try {
  await access(speechMp3)
  hasSpeech = speechDelay > 0
} catch {
  hasSpeech = false
}
console.log('[record] ffmpeg → mp4')
await new Promise((resolve, reject) => {
  const args = ['-y', '-i', staged]
  if (hasSpeech) {
    args.push('-itsoffset', speechDelay.toFixed(3), '-i', speechMp3, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac')
  }
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', finalMp4)
  const ff = spawn('ffmpeg', args, { stdio: 'inherit' })
  ff.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`))))
})
await rm(staged, { force: true })
console.log('[record] wrote', finalMp4)
