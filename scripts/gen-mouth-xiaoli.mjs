/**
 * Generate AI mouth-state patches for 小栗 using the configured SenseNova key,
 * then write them into public/demo-pack (+ optional SQLite update).
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { DatabaseSync } from 'node:sqlite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packDir = path.join(root, 'public/demo-pack')
const dbPath = path.join(
  process.env.HOME,
  'Library/Application Support/com.lingshu.avatarstudio/avatar-studio.db',
)

const STATE_PROMPTS = {
  half: 'Drop the lower jaw a little (about 5 px). Part the lips slightly: a small gap, the upper teeth just barely visible. Relaxed half-open speaking mouth.',
  open: 'Drop the lower jaw noticeably (about 14 px). Open the mouth into a tall oval with a hint of the upper teeth and the dark interior. Natural speech, not a scream.',
  round: 'Drop the lower jaw slightly (about 7 px). Round the lips and push them slightly forward as if saying "oh" or "oo": small circular opening, no teeth visible.',
  wide: 'Smile warmly. The mouth corners lift up, the cheeks rise, the lips are closed or only slightly parted, and a little of the upper teeth may show. Do not spread the lips into a flat "ee" shape; the smile should look warm and relaxed. The lower jaw stays almost still.',
  teeth:
    'Drop the lower jaw only a tiny amount (about 3 px). Part the lips slightly so the upper and lower front teeth are nearly touching, as if saying "sss" or "fff". A dark gap must be visible between the teeth.',
}

const COMMON = [
  'This is a 2D avatar edit. Same character, same facial identity, art style, lighting and camera angle.',
  'Change only the mouth, the lower jaw and the chin.',
  'The chin and jawline move as described; they must not stay in place.',
  'Keep the upper lip, nose, eyes, cheeks, ears, hair and background exactly as they are.',
].join(' ')

const SMILE_COMMON = [
  'This is a 2D avatar edit. Same character, same facial identity, art style, lighting and camera angle.',
  'Change only the mouth and the corners of the mouth; the cheeks may lift slightly.',
  'Keep the lower jaw almost still.',
  'Keep the nose, eyes, ears, hair and background exactly as they are.',
].join(' ')

function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v))
}

function roundRect(r) {
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    w: Math.max(1, Math.round(r.w)),
    h: Math.max(1, Math.round(r.h)),
  }
}

async function loadPng(file) {
  const buf = await readFile(file)
  const img = sharp(buf)
  const meta = await img.metadata()
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height, meta }
}

function createCanvas(w, h) {
  return { data: Buffer.alloc(w * h * 4, 0), width: w, height: h }
}

function drawImage(dst, src, dx, dy, dw = src.width, dh = src.height) {
  // nearest-neighbor blit with optional scale
  for (let y = 0; y < dh; y += 1) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / dh))
    for (let x = 0; x < dw; x += 1) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / dw))
      const si = (sy * src.width + sx) * 4
      const dxp = dx + x
      const dyp = dy + y
      if (dxp < 0 || dyp < 0 || dxp >= dst.width || dyp >= dst.height) continue
      const di = (dyp * dst.width + dxp) * 4
      const a = src.data[si + 3] / 255
      if (a <= 0) continue
      if (a >= 0.995) {
        dst.data[di] = src.data[si]
        dst.data[di + 1] = src.data[si + 1]
        dst.data[di + 2] = src.data[si + 2]
        dst.data[di + 3] = src.data[si + 3]
      } else {
        const ia = 1 - a
        dst.data[di] = Math.round(src.data[si] * a + dst.data[di] * ia)
        dst.data[di + 1] = Math.round(src.data[si + 1] * a + dst.data[di + 1] * ia)
        dst.data[di + 2] = Math.round(src.data[si + 2] * a + dst.data[di + 2] * ia)
        dst.data[di + 3] = Math.min(255, dst.data[di + 3] + src.data[si + 3])
      }
    }
  }
}

function crop(src, box) {
  const out = createCanvas(box.w, box.h)
  for (let y = 0; y < box.h; y += 1) {
    for (let x = 0; x < box.w; x += 1) {
      const sx = box.x + x
      const sy = box.y + y
      if (sx < 0 || sy < 0 || sx >= src.width || sy >= src.height) continue
      const si = (sy * src.width + sx) * 4
      const di = (y * box.w + x) * 4
      out.data[di] = src.data[si]
      out.data[di + 1] = src.data[si + 1]
      out.data[di + 2] = src.data[si + 2]
      out.data[di + 3] = src.data[si + 3]
    }
  }
  return out
}

function flattenWhite(src) {
  const out = createCanvas(src.width, src.height)
  for (let i = 0; i < src.data.length; i += 4) {
    const a = src.data[i + 3] / 255
    out.data[i] = Math.round(src.data[i] * a + 255 * (1 - a))
    out.data[i + 1] = Math.round(src.data[i + 1] * a + 255 * (1 - a))
    out.data[i + 2] = Math.round(src.data[i + 2] * a + 255 * (1 - a))
    out.data[i + 3] = 255
  }
  return out
}

async function canvasToPngBuffer(src) {
  return sharp(src.data, { raw: { width: src.width, height: src.height, channels: 4 } })
    .png()
    .toBuffer()
}

async function pngBufferToCanvas(buf, w, h) {
  const { data, info } = await sharp(buf)
    .resize(w, h, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

function darkShare(src, box) {
  let dark = 0
  let count = 0
  const x0 = Math.round(box.x + box.w * 0.2)
  const y0 = Math.round(box.y + box.h * 0.05)
  const w = Math.round(box.w * 0.6)
  const h = Math.round(box.h * 0.95)
  for (let y = y0; y < y0 + h; y += 2) {
    for (let x = x0; x < x0 + w; x += 2) {
      if (x < 0 || y < 0 || x >= src.width || y >= src.height) continue
      const i = (y * src.width + x) * 4
      const v = (src.data[i] + src.data[i + 1] + src.data[i + 2]) / 3
      if (v < 100) dark += 1
      count += 1
    }
  }
  return count ? dark / count : 0
}

async function makePatch(source, box, feather) {
  const patch = crop(source, box)
  // Soft elliptical alpha so the plate blends into the face.
  const cx = box.w / 2
  const cy = box.h / 2
  const rx = box.w * 0.48
  const ry = box.h * 0.48
  const featherN = Math.max(6, feather)
  for (let y = 0; y < box.h; y += 1) {
    for (let x = 0; x < box.w; x += 1) {
      const nx = (x - cx) / rx
      const ny = (y - cy) / ry
      const d = Math.sqrt(nx * nx + ny * ny)
      let a = 1
      if (d > 1) a = 0
      else if (d > 1 - featherN / Math.min(rx, ry)) {
        const t = (1 - d) / (featherN / Math.min(rx, ry))
        a = t * t * (3 - 2 * t)
      }
      const i = (y * box.w + x) * 4
      patch.data[i + 3] = Math.round(patch.data[i + 3] * a)
    }
  }
  return canvasToPngBuffer(patch)
}

async function editSenseNova(apiKey, prompt, imagePng, size) {
  const dataUrl = `data:image/png;base64,${imagePng.toString('base64')}`
  const body = {
    model: 'sensenova-u1.5-lite',
    prompt,
    size,
    response_format: 'b64_json',
    watermark: false,
    prompt_extend: true,
    images: [{ image_url: dataUrl }],
  }
  const res = await fetch('https://token.sensenova.cn/v1/images/edits', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`SenseNova ${res.status}: ${text.slice(0, 400)}`)
  }
  const json = await res.json()
  const first = json.data?.[0] ?? json.images?.[0]
  const b64 = first?.b64_json
  if (!b64) throw new Error('SenseNova returned no image')
  return Buffer.from(b64, 'base64')
}

async function main() {
  const manifest = JSON.parse(await readFile(path.join(packDir, 'manifest.json'), 'utf8'))
  const mouthDef = manifest.layers.mouth
  if (!mouthDef) throw new Error('demo-pack has no mouth layer')

  const db = new DatabaseSync(dbPath)
  const keyRow = db.prepare('SELECT value FROM secrets WHERE key = ?').get('sensenova')
  if (!keyRow?.value) throw new Error('No sensenova key in avatar-studio.db')
  const apiKey = keyRow.value

  const order = manifest.layerOrder ?? Object.keys(manifest.layers)
  const composed = createCanvas(manifest.canvas.width, manifest.canvas.height)
  for (const id of order) {
    if (id === 'mouthCavity') continue
    const def = manifest.layers[id]
    if (!def) continue
    const file = path.join(packDir, 'layers', `${id}.png`)
    const layer = await loadPng(file)
    drawImage(composed, layer, Math.round(def.offset.x), Math.round(def.offset.y), Math.round(def.size.w), Math.round(def.size.h))
  }

  const mouthBox = {
    x: mouthDef.offset.x,
    y: mouthDef.offset.y,
    w: mouthDef.size.w,
    h: mouthDef.size.h,
  }
  const centerX = mouthBox.x + mouthBox.w / 2
  const centerY = mouthBox.y + mouthBox.h / 2
  let cropW = Math.min(manifest.canvas.width, Math.max(320, mouthBox.w * 3.2))
  let cropH = Math.min(manifest.canvas.height, cropW * 1.375)
  if (cropH > manifest.canvas.height) {
    cropH = manifest.canvas.height
    cropW = Math.min(manifest.canvas.width, cropH / 1.375)
  }
  const faceCrop = roundRect({
    x: clamp(centerX - cropW / 2, 0, manifest.canvas.width - cropW),
    y: clamp(centerY - cropH * 0.6, 0, manifest.canvas.height - cropH),
    w: cropW,
    h: cropH,
  })
  const patchBox = roundRect({
    x: mouthBox.x - mouthBox.w * 0.22,
    y: mouthBox.y - mouthBox.h * 0.55,
    w: mouthBox.w + mouthBox.w * 0.44,
    h: mouthBox.h + mouthBox.h * 0.55 + mouthBox.h * 1.75,
  })
  const patchInCrop = {
    x: patchBox.x - faceCrop.x,
    y: patchBox.y - faceCrop.y,
    w: patchBox.w,
    h: patchBox.h,
  }
  const mouthInCrop = {
    x: mouthBox.x - faceCrop.x,
    y: mouthBox.y - faceCrop.y,
    w: mouthBox.w,
    h: mouthBox.h,
  }

  const baseCrop = flattenWhite(crop(composed, faceCrop))
  const workPng = await sharp(baseCrop.data, {
    raw: { width: baseCrop.width, height: baseCrop.height, channels: 4 },
  })
    .resize(768, 1024, { fit: 'fill' })
    .png()
    .toBuffer()

  const states = {}
  const feather = Math.max(8, Math.round(Math.min(patchBox.w, patchBox.h) * 0.065))

  console.log('[mouth] rest patch')
  const restPng = await makePatch(baseCrop, patchInCrop, feather)
  await writeFile(path.join(packDir, 'layers', 'mouthState_rest.png'), restPng)
  states.rest = { layer: 'mouthState_rest', box: patchBox }

  for (const [state, promptTail] of Object.entries(STATE_PROMPTS)) {
    const prompt = `${state === 'wide' ? SMILE_COMMON : COMMON} ${promptTail}`
    console.log(`[mouth] generate ${state}`)
    let accepted = false
    for (let attempt = 0; attempt < 2 && !accepted; attempt += 1) {
      try {
        const editedBuf = await editSenseNova(apiKey, prompt, workPng, '768x1024')
        const edited = await pngBufferToCanvas(editedBuf, faceCrop.w, faceCrop.h)
        const dark = darkShare(edited, mouthInCrop)
        const darkOk = state === 'open' ? dark > 0.03 : state === 'wide' ? true : dark > 0.004
        if (!darkOk) {
          console.warn(`[mouth] ${state} dark=${dark.toFixed(3)} retry`)
          continue
        }
        const patch = await makePatch(edited, patchInCrop, feather)
        await writeFile(path.join(packDir, 'layers', `mouthState_${state}.png`), patch)
        states[state] = { layer: `mouthState_${state}`, box: patchBox }
        accepted = true
        console.log(`[mouth] ${state} ok dark=${dark.toFixed(3)}`)
      } catch (err) {
        console.warn(`[mouth] ${state} failed:`, err.message ?? err)
      }
    }
    if (!accepted) console.warn(`[mouth] ${state} skipped`)
  }

  const count = Object.keys(states).length
  if (count < 3) throw new Error(`Only ${count} mouth states generated`)

  manifest.mouthStates = {
    pivot: {
      x: mouthBox.x + mouthBox.w / 2,
      y: mouthBox.y - mouthBox.h * 0.8,
    },
    crossfadeMs: 110,
    rest: 'rest',
    states,
  }
  manifest.textures = manifest.textures ?? {}
  for (const def of Object.values(states)) {
    manifest.textures[`tex_${def.layer}`] = {
      file: `layers/${def.layer}.png`,
      bbox: def.box,
    }
  }
  manifest.capabilities = { ...manifest.capabilities, mouth: 'texture' }
  manifest.updatedAt = Date.now()
  await writeFile(path.join(packDir, 'manifest.json'), JSON.stringify(manifest, null, 2))

  // Mirror into SQLite so the desktop app sees the same pack.
  const cid = manifest.id
  const row = db.prepare('SELECT manifest, persona, rig FROM characters WHERE id = ?').get(cid)
  if (row) {
    const nextManifest = { ...JSON.parse(row.manifest), ...manifest, persona: undefined }
    // keep persona out of manifest file merge — manifest table column only
    const storedManifest = JSON.parse(row.manifest)
    storedManifest.mouthStates = manifest.mouthStates
    storedManifest.textures = { ...storedManifest.textures, ...manifest.textures }
    storedManifest.capabilities = {
      ...storedManifest.capabilities,
      mouth: 'texture',
    }
    storedManifest.updatedAt = Date.now()
    db.prepare('UPDATE characters SET manifest = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(storedManifest),
      Date.now(),
      cid,
    )
    const insert = db.prepare(
      `INSERT INTO character_layers (character_id, layer_id, mime, data)
       VALUES (?, ?, 'image/png', ?)
       ON CONFLICT(character_id, layer_id) DO UPDATE SET data = excluded.data, mime = excluded.mime`,
    )
    for (const def of Object.values(states)) {
      const buf = await readFile(path.join(packDir, 'layers', `${def.layer}.png`))
      insert.run(cid, def.layer, buf)
    }
    console.log('[mouth] updated SQLite character', cid)
  }

  console.log('[mouth] done — states:', Object.keys(states).join(', '))
  db.close()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
