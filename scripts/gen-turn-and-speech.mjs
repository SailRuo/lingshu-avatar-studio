/**
 * Side-view plates (SenseNova edit) and a spoken line (Fish Audio)
 * for the 小栗 demo. Keys stay in the local database and are not printed.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packDir = path.join(root, 'public/demo-pack')
const turnDir = path.join(packDir, 'turns')
const dbPath = path.join(
  process.env.HOME,
  'Library/Application Support/com.lingshu.avatarstudio/avatar-studio.db',
)

const LINE = '你好，我是小栗。今天天气不错。'

const TURN_PROMPTS = {
  left: '几乎不要转头。成品必须看上去还是正面。只让视线和鼻尖向画面左侧偏五度以内。两只眼睛一样大，鼻子留在脸的正中，不要露出耳朵，不要四分之三侧脸。发型、衣服、身体、构图、人物大小和位置都保持原样。背景保持均匀深色。',
  right: '几乎不要转头。成品必须看上去还是正面。只让视线和鼻尖向画面右侧偏五度以内。两只眼睛一样大，鼻子留在脸的正中，不要露出耳朵，不要四分之三侧脸。发型、衣服、身体、构图、人物大小和位置都保持原样。背景保持均匀深色。',
  angry: '同一张角色，同一姿势、构图和大小。改成愤怒：眉毛向中间压低皱紧，眼睛眯起，嘴角向下，嘴唇闭紧，不要笑。不要转头。背景保持均匀的深色。',
  surprised: '同一张角色，同一姿势、构图和大小。改成惊讶：眉毛向上抬，眼睛睁大，嘴巴小幅张开成扁的竖椭圆，能看到一点上牙和舌头，不要嘟成圆孔，不要张成大洞。不要转头。背景保持均匀的深色。',
  nod: '同一张角色，身体和构图不要动。做一个能看出来的点头：下巴往下收，眼睛看向下方，头顶略微远离镜头。不要左右转头，不要歪头。幅度明显，但不要低头到只看见头发。背景保持均匀的深色。',
  'shake-left': '同一张角色在摇头说不。头明确转向画面左侧，大约二十度，能看到一侧耳朵的边缘，两只眼睛都还完整，不要变成正侧面，也不要几乎看不出转动。身体、衣服和人物在画面中的位置保持不变。背景保持均匀的深色。',
  'shake-right': '同一张角色在摇头说不。头明确转向画面右侧，大约二十度，能看到一侧耳朵的边缘，两只眼睛都还完整，不要变成正侧面，也不要几乎看不出转动。身体、衣服和人物在画面中的位置保持不变。背景保持均匀的深色。',
}

function loadConfig() {
  const db = new DatabaseSync(dbPath)
  const secrets = Object.fromEntries(
    db.prepare('SELECT key, value FROM secrets').all().map((row) => [row.key, row.value]),
  )
  const settings = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'providers'").get().value)
  db.close()
  const fish = settings.providers.find((provider) => provider.id === 'fishaudio')
  const sense = settings.providers.find((provider) => provider.id === 'sensenova')
  if (!secrets.sensenova) throw new Error('missing sensenova key')
  if (!secrets.fishaudio) throw new Error('missing fishaudio key')
  if (!fish?.extra?.referenceId) throw new Error('missing fish reference id')
  return {
    senseKey: secrets.sensenova,
    fishKey: secrets.fishaudio,
    referenceId: fish.extra.referenceId,
    fishModel: fish.models?.tts || 's2.1-pro-free',
    imageModel: sense?.models?.image || 'sensenova-u1.5-lite',
  }
}

async function composeFront() {
  const manifest = JSON.parse(await readFile(path.join(packDir, 'manifest.json'), 'utf8'))
  const width = manifest.canvas.width
  const height = manifest.canvas.height
  const layers = []
  for (const id of manifest.layerOrder ?? []) {
    const def = manifest.layers[id]
    if (!def || id === 'mouthCavity') continue
    const file = path.join(packDir, 'layers', `${id}.png`)
    const input = await sharp(file)
      .resize(Math.max(1, Math.round(def.size.w)), Math.max(1, Math.round(def.size.h)), { fit: 'fill' })
      .png()
      .toBuffer()
    layers.push({
      input,
      left: Math.round(def.offset.x),
      top: Math.round(def.offset.y),
    })
  }
  const composed = await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 12, g: 16, b: 24, alpha: 1 },
    },
  })
    .composite(layers)
    .png()
    .toBuffer()
  return sharp(composed).resize(768, 1024, { fit: 'fill' }).png().toBuffer()
}

async function editSenseNova(apiKey, model, prompt, imagePng) {
  const dataUrl = `data:image/png;base64,${imagePng.toString('base64')}`
  const res = await fetch('https://token.sensenova.cn/v1/images/edits', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      prompt,
      size: '768x1024',
      response_format: 'b64_json',
      watermark: false,
      prompt_extend: false,
      images: [{ image_url: dataUrl }],
    }),
  })
  if (!res.ok) {
    const text = await res.text()
    const error = new Error(`SenseNova ${res.status}: ${text.slice(0, 300)}`)
    error.status = res.status
    throw error
  }
  const json = await res.json()
  const b64 = json.data?.[0]?.b64_json ?? json.images?.[0]?.b64_json
  if (!b64) throw new Error('SenseNova returned no image')
  return Buffer.from(b64, 'base64')
}

async function speakFish(config) {
  const res = await fetch('https://api.fish.audio/v1/tts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.fishKey}`,
      'Content-Type': 'application/json',
      model: config.fishModel,
    },
    body: JSON.stringify({
      text: LINE,
      reference_id: config.referenceId,
      format: 'mp3',
      latency: 'balanced',
    }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Fish ${res.status}: ${text.slice(0, 300)}`)
  }
  const type = res.headers.get('content-type') ?? ''
  if (type.includes('application/json')) {
    const text = await res.text()
    throw new Error(`Fish returned JSON: ${text.slice(0, 300)}`)
  }
  return Buffer.from(await res.arrayBuffer())
}

const config = loadConfig()
await mkdir(turnDir, { recursive: true })
console.log('[gen] compose front')
const front = await composeFront()
await writeFile(path.join(turnDir, 'front.png'), front)

async function withRetry(label, fn) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return await fn()
    } catch (err) {
      const status = err?.status
      const wait = status === 429 ? 8000 * attempt : 2000
      console.warn(`[gen] ${label} attempt ${attempt} failed: ${err.message ?? err}`)
      if (attempt === 4) throw err
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
}

for (const name of ['nod', 'shake-left', 'shake-right']) {
  console.log('[gen] turn', name)
  const png = await withRetry(name, () =>
    editSenseNova(config.senseKey, config.imageModel, TURN_PROMPTS[name], front),
  )
  await writeFile(path.join(turnDir, `${name}.png`), png)
  console.log('[gen]', name, 'ok', png.length)
}
console.log('[gen] done')
