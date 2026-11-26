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

/** The pictures speech actually switches. Closed lips stay on the original face. */
const GENERATED_STATES: Array<Exclude<MouthStateId, 'rest'>> = [
  'open',
  'round',
  'teeth',
  'purse',
]

const STATE_LABELS: Record<MouthStateId, string> = {
  rest: '闭嘴',
  half: '微开',
  open: '张嘴',
  round: '圆唇',
  purse: '撮唇',
  wide: '微笑',
  teeth: '露齿',
  frown: '撇嘴',
}

/**
 * The chin stays where it is. A jaw-drop instruction makes the mouth float
 * onto the chin, which is the failure this pipeline is built to avoid.
 */
const COMMON_PROMPT = [
  'Same drawing, same person, same lips, same lip color, same place on the face.',
  'Change only how far these lips are parted.',
  'Do not drop the chin. Do not move the jawline. Do not show a tongue.',
  'Do not make a black hole or a perfect circle.',
  'Keep the nose, eyes, cheeks, ears, hair and background unchanged.',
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
  half: 'Part these lips a little. A short row of upper teeth, and a thin dark opening under them. Wider than tall. The chin does not move.',
  open: 'Part these lips for the vowel a. Show the upper teeth and a dark mouth interior under them. The opening is wider than it is tall. Natural speech, not a scream.',
  round: 'Part these lips into a soft oval for the vowel o. Wider than tall, not a circle and not a hole. The chin does not move.',
  purse: 'Part these lips into a short narrow gap for the vowel u. Corners pulled in, smaller than the oval. Not a circle and not a vertical slot. The chin does not move.',
  wide: 'Smile warmly. The mouth corners lift up, the cheeks rise, the lips are closed or only slightly parted, and a little of the upper teeth may show. The lower jaw stays still.',
  teeth: 'The mouth stays nearly closed. Separate the lips only a little, so a short row of the upper teeth shows and a thin dark opening sits under those teeth. The lips still meet at both corners. Do not open a deep mouth.',
  frown: 'Close the mouth and pull the corners down into a frown. Do not open the lips. Keep the jaw, chin, eyes, and the size of the head exactly as they are.',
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
    for (let attempt = 0; attempt < 3 && !accepted; attempt += 1) {
      try {
        const statePrompt = STATE_PROMPTS[state as Exclude<MouthStateId, 'rest'>]
        const commonPrompt = state === 'wide' || state === 'frown' ? SMILE_COMMON_PROMPT : COMMON_PROMPT
        const edited = await editImage({
          provider,
          apiKey: options.apiKey,
          modelOverride: options.model,
          prompt: `${commonPrompt} ${statePrompt}`,
          size: target.size,
          image: workImageBlob,
          mask: maskBlob,
          signal,
          promptExtend: false,
        })
        const aspect = edited.width / Math.max(1, edited.height)
        if (Math.abs(aspect - crop.w / crop.h) > 0.12) {
          notes.push(`${STATE_LABELS[state]}：返回图片比例不符，已重试。`)
          continue
        }
        const editedCrop = await scaleBlobToCanvas(edited.blob, crop.w, crop.h)
        const offset = findOffset(baseCrop, editedCrop, noseRegion(crop, mouthBox), 12)
        const aligned = shiftCanvas(editedCrop, -offset.x, -offset.y)
        // The model redraws the whole face. Keep only the lip ellipse, so the
        // chin and the rest of the head stay the original pixels.
        const pasted = pasteMouthEllipse(baseCrop, aligned, mouthInCrop)
        const problem = openingProblem(state, pasted, mouthInCrop)
        if (problem && state !== 'wide' && state !== 'frown') {
          notes.push(`${STATE_LABELS[state]}：${problem}，已重试。`)
          continue
        }
        layers[`mouthState_${state}`] = await makePatch(pasted, patchInCrop, patchFeather)
        states[state] = { layer: `mouthState_${state}`, box: patchBox }
        generated.push(state)
        accepted = true
      } catch (err) {
        notes.push(`${STATE_LABELS[state]}：${err instanceof Error ? err.message : '生成失败'}`)
        if (err instanceof ProviderError && err.kind === 'rate_limit' && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 8000 * (attempt + 1)))
        }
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
          crossfadeMs: 45,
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
 * mouth sits in the middle of the crop. Leaving empty space under the chin
 * makes the model drop the jaw into it.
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
  const y = clamp(centerY - cropH * 0.5, 0, height - cropH)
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

/**
 * Copies only the lip ellipse from the edit onto the original face.
 * Pixels outside the ellipse, including the chin, stay the original drawing.
 */
function pasteMouthEllipse(
  base: HTMLCanvasElement,
  edited: HTMLCanvasElement,
  mouth: Rect,
): HTMLCanvasElement {
  const out = createCanvas(base.width, base.height)
  const ctx = out.getContext('2d')
  if (!ctx) return base
  ctx.drawImage(base, 0, 0)
  const baseCtx = base.getContext('2d', { willReadFrequently: true })
  const editCtx = edited.getContext('2d', { willReadFrequently: true })
  if (!baseCtx || !editCtx) return out
  const cx = mouth.x + mouth.w / 2
  const cy = mouth.y + mouth.h / 2
  const rx = Math.max(12, mouth.w * 0.85)
  const ry = Math.max(12, mouth.h * 1.8)
  const x0 = clamp(Math.floor(cx - rx * 1.12), 0, base.width - 1)
  const y0 = clamp(Math.floor(cy - ry * 1.12), 0, base.height - 1)
  const x1 = clamp(Math.ceil(cx + rx * 1.12), x0 + 1, base.width)
  const y1 = clamp(Math.ceil(cy + ry * 1.12), y0 + 1, base.height)
  const bw = x1 - x0
  const bh = y1 - y0
  const baseData = baseCtx.getImageData(x0, y0, bw, bh)
  const editData = editCtx.getImageData(x0, y0, bw, bh)
  const outData = ctx.getImageData(x0, y0, bw, bh)
  const skinAt = (data: Uint8ClampedArray, index: number) => {
    const r = data[index] ?? 0
    const g = data[index + 1] ?? 0
    const b = data[index + 2] ?? 0
    const a = data[index + 3] ?? 0
    return a > 220 && r > 200 && g > 155 && b > 125 && r - b < 110 && b < 230
  }
  const bias = [0, 0, 0]
  let samples = 0
  const sumBase = [0, 0, 0]
  const sumEdit = [0, 0, 0]
  for (let y = 0; y < bh; y += 1) {
    for (let x = 0; x < bw; x += 1) {
      const d = Math.hypot((x0 + x - cx) / rx, (y0 + y - cy) / ry)
      if (d < 0.92 || d > 1.08) continue
      const index = (y * bw + x) * 4
      if (!skinAt(baseData.data, index) || !skinAt(editData.data, index)) continue
      for (let channel = 0; channel < 3; channel += 1) {
        sumBase[channel] += baseData.data[index + channel] ?? 0
        sumEdit[channel] += editData.data[index + channel] ?? 0
      }
      samples += 1
    }
  }
  if (samples > 0) {
    for (let channel = 0; channel < 3; channel += 1) {
      bias[channel] = Math.round(sumBase[channel] / samples - sumEdit[channel] / samples)
    }
  }
  for (let y = 0; y < bh; y += 1) {
    for (let x = 0; x < bw; x += 1) {
      const d = Math.hypot((x0 + x - cx) / rx, (y0 + y - cy) / ry)
      if (d >= 1.08) continue
      const index = (y * bw + x) * 4
      let r = editData.data[index] ?? 0
      let g = editData.data[index + 1] ?? 0
      let b = editData.data[index + 2] ?? 0
      if (skinAt(editData.data, index)) {
        r = clamp(r + bias[0], 0, 255)
        g = clamp(g + bias[1], 0, 255)
        b = clamp(b + bias[2], 0, 255)
      }
      const t = d <= 0.92 ? 1 : (1.08 - d) / 0.16
      outData.data[index] = Math.round(r * t + (baseData.data[index] ?? 0) * (1 - t))
      outData.data[index + 1] = Math.round(g * t + (baseData.data[index + 1] ?? 0) * (1 - t))
      outData.data[index + 2] = Math.round(b * t + (baseData.data[index + 2] ?? 0) * (1 - t))
      outData.data[index + 3] = baseData.data[index + 3] ?? 255
    }
  }
  ctx.putImageData(outData, x0, y0)
  return out
}

/** Why this opening cannot be used, or null when it is a usable mouth. */
function openingProblem(
  state: MouthStateId,
  canvas: HTMLCanvasElement,
  mouth: Rect,
): string | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  const cx = mouth.x + mouth.w / 2
  const cy = mouth.y + mouth.h / 2
  const rx = Math.max(12, mouth.w * 0.85)
  const ry = Math.max(12, mouth.h * 1.8)
  const x0 = clamp(Math.floor(cx - rx), 0, canvas.width - 1)
  const y0 = clamp(Math.floor(cy - ry), 0, canvas.height - 1)
  const x1 = clamp(Math.ceil(cx + rx), x0 + 1, canvas.width)
  const y1 = clamp(Math.ceil(cy + ry), y0 + 1, canvas.height)
  const data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data
  let minX = x1
  let maxX = x0
  let minY = y1
  let maxY = y0
  let marks = 0
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      if (Math.hypot((x - cx) / rx, (y - cy) / ry) > 1) continue
      const index = ((y - y0) * (x1 - x0) + (x - x0)) * 4
      const r = data[index] ?? 255
      const g = data[index + 1] ?? 255
      const b = data[index + 2] ?? 255
      const dark = r < 110 && g < 85 && b < 85
      const tooth = r > 200 && g > 185 && b > 165 && r - b < 80
      if (!dark && !tooth) continue
      marks += 1
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (marks < 8) return '嘴几乎没张开'
  const width = maxX - minX + 1
  const height = maxY - minY + 1
  // The paste is already clipped to the lip ellipse, so the opening cannot
  // grow past the lips. Reject only a vertical slot or a near-circle.
  if (height > width * 1.05) return '开口变成了竖缝'
  if (state === 'round' && height > width * 0.9) return '圆口太圆了'
  return null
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
