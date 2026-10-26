import type {
  CharacterRecord,
  MouthStateDef,
  MouthStateId,
  MouthStateSet,
  Rect,
} from '../../types/character'
import type { ProviderConfig } from '../../types/provider'
import { ProviderError } from '../providers/http'
import { editImage } from '../providers/image'
import { editSizeForProvider } from '../providers/imageSizes'
import { canvasFromBlob, canvasToBlob, cropCanvas } from '../imaging/canvas'
import { canvasToPngBlob, flattenOnColor, maskToProviderPng, scaleBlobToCanvas, scaleCanvas } from '../imaging/compose'
import { createCanvas, maskFromRect } from '../cv/masks'
import { appendNotes } from './redrawPlan'
import { providerSupportsMaskEdit } from './redrawPart'
import { composeWithoutMouth } from './openMouthReference'
import type { CharacterProgressEvent } from './createCharacter'

const GENERATED_STATES: Array<Exclude<MouthStateId, 'rest'>> = [
  'half',
  'open',
  'round',
  'wide',
  'teeth',
]

const STATE_LABELS: Record<MouthStateId, string> = {
  rest: '闭嘴',
  half: '微开',
  open: '张嘴',
  round: '圆唇',
  wide: '微笑',
  teeth: '露齿',
}

/**
 * The instruction shared by every state.
 *
 * Two things matter here. The model must be told that the jaw moves — a
 * mouth-only instruction produces a mouth floating on a static chin. And it
 * must be told to leave the rest of the face alone; the face crop already
 * makes that easy, but the wording keeps the result inside the crop.
 */
const COMMON_PROMPT = [
  'This is a 2D avatar edit. Same character, same facial identity, art style, lighting and camera angle.',
  'Change only the mouth, the lower jaw and the chin.',
  'The chin and jawline move as described; they must not stay in place.',
  'The lower lip and chin travel together, the skin under the lower lip stretches, and the neck stays connected to the jaw.',
  'Keep the upper lip, nose, eyes, cheeks, ears, hair and background exactly as they are.',
].join(' ')

/**
 * A smile does not drop the jaw, so it needs its own instruction: the shared
 * prompt above insists that the chin moves, which would turn the smile into a
 * speaking mouth.
 */
const SMILE_COMMON_PROMPT = [
  'This is a 2D avatar edit. Same character, same facial identity, art style, lighting and camera angle.',
  'Change only the mouth and the corners of the mouth; the cheeks may lift slightly.',
  'Keep the lower jaw almost still.',
  'Keep the nose, eyes, ears, hair and background exactly as they are.',
].join(' ')

const STATE_PROMPTS: Record<Exclude<MouthStateId, 'rest'>, string> = {
  half: 'Drop the lower jaw a little (about 5 px). Part the lips slightly: a small gap, the upper teeth just barely visible. Relaxed half-open speaking mouth.',
  open: 'Drop the lower jaw noticeably (about 14 px). Open the mouth into a tall oval with a hint of the upper teeth and the dark interior. Natural speech, not a scream.',
  round: 'Drop the lower jaw slightly (about 7 px). Round the lips and push them slightly forward as if saying "oh" or "oo": small circular opening, no teeth visible.',
  wide: 'Smile warmly. The mouth corners lift up, the cheeks rise, the lips are closed or only slightly parted, and a little of the upper teeth may show. Do not spread the lips into a flat "ee" shape; the smile should look warm and relaxed. The lower jaw stays almost still.',
  teeth: 'Drop the lower jaw only a tiny amount (about 3 px). Part the lips slightly so the upper and lower front teeth are nearly touching, as if saying "sss" or "fff". A dark gap must be visible between the teeth; the teeth are attached to the gums with a soft shadow behind them, natural slightly irregular edges, not flat and not floating.',
}

export interface GenerateMouthStatesOptions {
  record: CharacterRecord
  provider: ProviderConfig
  apiKey: string
  model?: string
  signal?: AbortSignal
  /** States to (re)generate. Defaults to all of them. */
  states?: MouthStateId[]
  onProgress?: (event: CharacterProgressEvent) => void
}

export interface GenerateMouthStatesResult {
  record: CharacterRecord
  generated: MouthStateId[]
  failed: MouthStateId[]
  notes: string[]
}

export async function generateMouthStates(
  options: GenerateMouthStatesOptions,
): Promise<GenerateMouthStatesResult> {
  const { record, provider, signal } = options
  if (!provider.supportsEdit || !provider.models.image) {
    throw new ProviderError('unsupported', '当前图像模型不支持参考图编辑，无法生成嘴型贴图。', {
      providerId: provider.id,
    })
  }
  const mouthDef = record.manifest.layers.mouth
  if (!mouthDef) {
    throw new Error('这个角色没有独立的嘴部图层，无法生成嘴型贴图。')
  }
  const mouthBox = {
    x: mouthDef.offset.x,
    y: mouthDef.offset.y,
    w: mouthDef.size.w,
    h: mouthDef.size.h,
  }
  const crop = faceCropFor(record, mouthBox)
  const patchBox = roundRect(patchBoxFor(record, mouthBox))
  const patchInCrop = {
    x: patchBox.x - crop.x,
    y: patchBox.y - crop.y,
    w: patchBox.w,
    h: patchBox.h,
  }
  if (
    patchInCrop.x < 0 ||
    patchInCrop.y < 0 ||
    patchInCrop.x + patchInCrop.w > crop.w ||
    patchInCrop.y + patchInCrop.h > crop.h
  ) {
    throw new Error('嘴部区域超出了脸部裁切范围，请重新生成角色后再试。')
  }
  const mouthInCrop = {
    x: mouthBox.x - crop.x,
    y: mouthBox.y - crop.y,
    w: mouthBox.w,
    h: mouthBox.h,
  }

  const target = editSizeForProvider(provider, crop.w, crop.h)
  const maskMode = providerSupportsMaskEdit(provider)
  const baseFull = await composeClosedMouth(record)
  const baseCrop = cropCanvas(baseFull, crop)
  const baseFlat = flattenOnColor(baseCrop, '#ffffff')
  const workImage = scaleCanvas(baseFlat, target.width, target.height)
  const workImageBlob = await canvasToPngBlob(workImage)

  const maskRect = {
    x: (patchInCrop.x * target.width) / crop.w,
    y: (patchInCrop.y * target.height) / crop.h,
    w: (patchInCrop.w * target.width) / crop.w,
    h: (patchInCrop.h * target.height) / crop.h,
  }
  const feather = Math.max(4, Math.round(Math.min(patchBox.w, patchBox.h) * 0.05))
  const patchFeather = Math.max(8, Math.round(Math.min(patchBox.w, patchBox.h) * 0.065))
  const maskBlob = maskMode
    ? await maskToProviderPng(
        maskFromRect(target.width, target.height, maskRect),
        target.width,
        target.height,
        feather,
        true,
      )
    : undefined

  const requested: MouthStateId[] = options.states?.length
    ? options.states
    : (['rest', ...GENERATED_STATES] as MouthStateId[])
  const states: Partial<Record<MouthStateId, MouthStateDef>> = {
    ...(record.manifest.mouthStates?.states ?? {}),
  }
  const layers = { ...record.layers }
  const generated: MouthStateId[] = []
  const failed: MouthStateId[] = []
  const notes: string[] = []

  if (requested.includes('rest') || !states.rest) {
    layers.mouthState_rest = await makePatch(baseCrop, patchInCrop, patchFeather)
    states.rest = { layer: 'mouthState_rest', box: patchBox }
    generated.push('rest')
  }

  const work = requested.filter((state) => state !== 'rest')
  for (let index = 0; index < work.length; index += 1) {
    const state = work[index]
    options.onProgress?.({
      step: 'mouth-states',
      label: `生成嘴型：${STATE_LABELS[state]}（${index + 1}/${work.length}）`,
      progress: 0.1 + (0.8 * index) / Math.max(1, work.length),
    })
    let accepted = false
    for (let attempt = 0; attempt < 2 && !accepted; attempt += 1) {
      try {
        const statePrompt = STATE_PROMPTS[state as Exclude<MouthStateId, 'rest'>]
        const commonPrompt = state === 'wide' ? SMILE_COMMON_PROMPT : COMMON_PROMPT
        const edited = await editImage({
          provider,
          apiKey: options.apiKey,
          modelOverride: options.model,
          prompt: `${commonPrompt} ${statePrompt}`,
          size: target.size,
          image: workImageBlob,
          mask: maskBlob,
          signal,
        })
        const aspect = edited.width / Math.max(1, edited.height)
        if (Math.abs(aspect - crop.w / crop.h) > 0.12) {
          notes.push(`${STATE_LABELS[state]}：返回图片比例不符，已重试。`)
          continue
        }
        const editedCrop = await scaleBlobToCanvas(edited.blob, crop.w, crop.h)
        const outside = outsideDiff(baseFlat, flattenOnColor(editedCrop, '#ffffff'), patchInCrop)
        const stats = mouthStats(editedCrop, mouthInCrop)
        // A smile can be closed-lipped, so it must not be rejected for having
        // no dark mouth interior. The speaking states still need one.
        const darkOk =
          state === 'open' ? stats.dark > 0.03 : state === 'wide' ? true : stats.dark > 0.004
        const valid = outside < 10 && darkOk
        if (!valid) {
          notes.push(
            `${STATE_LABELS[state]}：校验未通过（框外差异 ${outside.toFixed(1)}，暗部 ${(stats.dark * 100).toFixed(1)}%），已重试。`,
          )
          continue
        }
        const offset = findOffset(baseCrop, editedCrop, noseRegion(crop, mouthBox), 12)
        const aligned = shiftCanvas(editedCrop, -offset.x, -offset.y)
        layers[`mouthState_${state}`] = await makePatch(aligned, patchInCrop, patchFeather)
        states[state] = { layer: `mouthState_${state}`, box: patchBox }
        generated.push(state)
        accepted = true
      } catch (err) {
        notes.push(`${STATE_LABELS[state]}：${err instanceof Error ? err.message : '生成失败'}`)
      }
    }
    if (!accepted) failed.push(state)
  }

  const now = Date.now()
  const count = Object.keys(states).length
  const mouthStates: MouthStateSet | undefined =
    count >= 2
      ? {
          pivot: {
            x: mouthBox.x + mouthBox.w / 2,
            y: mouthBox.y - mouthBox.h * 0.8,
          },
          crossfadeMs: 110,
          rest: 'rest',
          states,
        }
      : record.manifest.mouthStates
  const textures = { ...record.manifest.textures }
  for (const def of Object.values(states)) {
    if (!def) continue
    textures[`tex_${def.layer}`] = { file: `layers/${def.layer}.png`, bbox: def.box }
  }
  const nextManifest = {
    ...record.manifest,
    updatedAt: now,
    mouthStates,
    textures,
    capabilities: {
      ...record.manifest.capabilities,
      mouth: count >= 3 ? ('texture' as const) : record.manifest.capabilities.mouth,
    },
  }
  const withManifest: CharacterRecord = {
    ...record,
    layers,
    manifest: nextManifest,
    updatedAt: now,
  }
  const next = appendNotes(withManifest, [
    `嘴型贴图：已生成 ${generated.length} 个状态。`,
    ...notes,
  ])
  options.onProgress?.({ step: 'mouth-states', label: '嘴型贴图完成', progress: 1 })
  return { record: next, generated, failed, notes }
}

/** A closed-mouth picture: the character without mouth layers, plus the lips. */
async function composeClosedMouth(record: CharacterRecord): Promise<HTMLCanvasElement> {
  const base = await composeWithoutMouth(record)
  const canvas = createCanvas(record.manifest.canvas.width, record.manifest.canvas.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  ctx.drawImage(base, 0, 0)
  const mouthDef = record.manifest.layers.mouth
  const mouthBlob = record.layers.mouth
  if (mouthDef && mouthBlob) {
    const layer = await canvasFromBlob(mouthBlob)
    ctx.drawImage(layer, mouthDef.offset.x, mouthDef.offset.y, mouthDef.size.w, mouthDef.size.h)
  }
  return canvas
}

/**
 * The face crop sent to the model.
 *
 * Sending the whole character makes the model redraw the body and background;
 * a crop from the forehead to the neck keeps the edit inside the face. The
 * mouth is placed at 60% of the crop height, which leaves room for a dropped
 * jaw below it.
 */
function faceCropFor(record: CharacterRecord, mouthBox: Rect): Rect {
  const { width, height } = record.manifest.canvas
  const centerX = mouthBox.x + mouthBox.w / 2
  const centerY = mouthBox.y + mouthBox.h / 2
  let cropW = Math.min(width, Math.max(320, mouthBox.w * 3.2))
  let cropH = Math.min(height, cropW * 1.375)
  if (cropH > height) {
    cropH = height
    cropW = Math.min(width, cropH / 1.375)
  }
  const x = clamp(centerX - cropW / 2, 0, width - cropW)
  const y = clamp(centerY - cropH * 0.6, 0, height - cropH)
  return roundRect({ x, y, w: cropW, h: cropH })
}

/** The mouth plus chin patch that the runtime swaps. */
function patchBoxFor(_record: CharacterRecord, mouthBox: Rect): Rect {
  // The margins are wide on purpose: the patch is feathered from the box edge
  // inwards, so the fully opaque part has to cover the mouth and chin with
  // room to spare. A tight box puts the feather on the lips and the seam
  // shows as a rectangle.
  const padX = mouthBox.w * 0.22
  const padY = mouthBox.h * 0.55
  const chin = mouthBox.h * 1.75
  return {
    x: mouthBox.x - padX,
    y: mouthBox.y - padY,
    w: mouthBox.w + padX * 2,
    h: mouthBox.h + padY + chin,
  }
}

function noseRegion(crop: Rect, mouthBox: Rect): Rect {
  const centerX = mouthBox.x + mouthBox.w / 2 - crop.x
  const centerY = mouthBox.y + mouthBox.h / 2 - crop.y
  return {
    x: clamp(centerX - 25, 0, Math.max(0, crop.w - 50)),
    y: clamp(centerY - 130, 0, Math.max(0, crop.h - 50)),
    w: 50,
    h: 50,
  }
}

async function makePatch(
  source: HTMLCanvasElement,
  box: Rect,
  feather: number,
): Promise<Blob> {
  const canvas = createCanvas(box.w, box.h)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  ctx.drawImage(source, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h)
  const maskCanvas = createCanvas(box.w, box.h)
  const maskCtx = maskCanvas.getContext('2d')
  if (!maskCtx) return canvasToBlob(canvas)
  // The rounded rectangle is inset by one feather and then blurred, so the
  // alpha is zero at the patch border and only reaches full opacity well
  // inside it. Without the inset the blur is clipped by the box and the edge
  // keeps a half-transparent step, which reads as a rectangular seam.
  const inset = Math.max(6, Math.round(feather))
  const radius = Math.min(box.w, box.h) * 0.18
  maskCtx.filter = `blur(${feather}px)`
  if (maskCtx.filter !== 'none') {
    maskCtx.fillStyle = '#ffffff'
    roundedRectPath(maskCtx, inset, inset, box.w - inset * 2, box.h - inset * 2, radius)
    maskCtx.fill()
  } else {
    // Older WebKit ignores `ctx.filter`. Approximate the same ramp with a
    // stack of rounded rectangles: alpha 0 at the box edge, full opacity one
    // feather inside it.
    const steps = Math.max(6, Math.round(feather))
    maskCtx.fillStyle = '#ffffff'
    for (let i = 0; i < steps; i += 1) {
      const t = i / (steps - 1)
      const stepInset = feather * t
      maskCtx.globalAlpha = t * t * (3 - 2 * t)
      roundedRectPath(
        maskCtx,
        stepInset,
        stepInset,
        box.w - stepInset * 2,
        box.h - stepInset * 2,
        radius,
      )
      maskCtx.fill()
    }
    maskCtx.globalAlpha = 1
  }
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(maskCanvas, 0, 0)
  ctx.globalCompositeOperation = 'source-over'
  return canvasToBlob(canvas)
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function shiftCanvas(source: HTMLCanvasElement, dx: number, dy: number): HTMLCanvasElement {
  const out = createCanvas(source.width, source.height)
  const ctx = out.getContext('2d')
  if (!ctx) return source
  ctx.drawImage(source, dx, dy)
  return out
}

/** Mean RGB difference outside the mouth+chin box, 0..255. */
function outsideDiff(a: HTMLCanvasElement, b: HTMLCanvasElement, box: Rect): number {
  const ctxA = a.getContext('2d', { willReadFrequently: true })
  const ctxB = b.getContext('2d', { willReadFrequently: true })
  if (!ctxA || !ctxB) return 0
  const da = ctxA.getImageData(0, 0, a.width, a.height).data
  const db = ctxB.getImageData(0, 0, b.width, b.height).data
  let sum = 0
  let count = 0
  for (let y = 0; y < a.height; y += 2) {
    for (let x = 0; x < a.width; x += 2) {
      if (x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h) continue
      const i = (y * a.width + x) * 4
      sum +=
        (Math.abs(da[i] - db[i]) +
          Math.abs(da[i + 1] - db[i + 1]) +
          Math.abs(da[i + 2] - db[i + 2])) /
        3
      count += 1
    }
  }
  return count ? sum / count : 0
}

/** Share of dark (mouth interior) and bright (teeth/skin) pixels. */
function mouthStats(canvas: HTMLCanvasElement, box: Rect): { dark: number; bright: number } {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return { dark: 0, bright: 0 }
  const x = Math.max(0, Math.round(box.x + box.w * 0.2))
  const y = Math.max(0, Math.round(box.y + box.h * 0.05))
  const w = Math.max(1, Math.round(box.w * 0.6))
  const h = Math.max(1, Math.round(box.h * 0.95))
  const data = ctx.getImageData(x, y, w, h).data
  let dark = 0
  let bright = 0
  let count = 0
  for (let i = 0; i < data.length; i += 4) {
    const value = (data[i] + data[i + 1] + data[i + 2]) / 3
    if (value < 100) dark += 1
    if (value > 195) bright += 1
    count += 1
  }
  return count ? { dark: dark / count, bright: bright / count } : { dark: 0, bright: 0 }
}

/**
 * Finds how far the edited crop drifted against the base.
 *
 * The model re-renders the whole face crop, so the result can be a few pixels
 * off. Matching the nose bridge is enough to line the patch back up; a full
 * landmark pass would cost more than the drift it removes.
 */
function findOffset(
  base: HTMLCanvasElement,
  edited: HTMLCanvasElement,
  region: Rect,
  search: number,
): { x: number; y: number } {
  const scale = 0.5
  const w = Math.max(8, Math.round(base.width * scale))
  const h = Math.max(8, Math.round(base.height * scale))
  const small = (canvas: HTMLCanvasElement) => {
    const c = createCanvas(w, h)
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(canvas, 0, 0, w, h)
    return ctx.getImageData(0, 0, w, h)
  }
  const a = small(base)
  const b = small(edited)
  if (!a || !b) return { x: 0, y: 0 }
  const rx = Math.max(0, Math.round(region.x * scale))
  const ry = Math.max(0, Math.round(region.y * scale))
  const rw = Math.min(w - rx, Math.round(region.w * scale))
  const rh = Math.min(h - ry, Math.round(region.h * scale))
  if (rw < 4 || rh < 4) return { x: 0, y: 0 }
  const gray = (data: Uint8ClampedArray, index: number) =>
    (data[index] + data[index + 1] + data[index + 2]) / 3
  const radius = Math.max(2, Math.round(search * scale))
  let bestX = 0
  let bestY = 0
  let bestDiff = Number.POSITIVE_INFINITY
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      let sum = 0
      let count = 0
      for (let y = 0; y < rh; y += 2) {
        for (let x = 0; x < rw; x += 2) {
          const ax = rx + x
          const ay = ry + y
          const bx = ax + dx
          const by = ay + dy
          if (bx < 0 || by < 0 || bx >= w || by >= h) continue
          sum += Math.abs(gray(a.data, (ay * w + ax) * 4) - gray(b.data, (by * w + bx) * 4))
          count += 1
        }
      }
      if (!count) continue
      const diff = sum / count
      if (diff < bestDiff) {
        bestDiff = diff
        bestX = dx
        bestY = dy
      }
    }
  }
  return { x: Math.round(bestX / scale), y: Math.round(bestY / scale) }
}

function roundRect(rect: Rect): Rect {
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    w: Math.max(1, Math.round(rect.w)),
    h: Math.max(1, Math.round(rect.h)),
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
