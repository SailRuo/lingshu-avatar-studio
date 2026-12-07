import type { ProviderConfig } from '../../types/provider'
import { findOffset } from '../imaging/align'
import { canvasFromBlob, canvasToBlob } from '../imaging/canvas'
import { editImage } from '../providers/image'
import { editSizeForProvider } from '../providers/imageSizes'
import { checkClosedEyes, cleanRemnantLashes, editPolygon, fillOpenings, type ClosedEyeCheck } from './closedEyesCore'
import type { Ellipse, EyeShape, Point } from './types'

const PROMPTS = [
  'Close both eyes gently, as in a calm blink. The upper eyelid smoothly covers the eye and the upper eyelashes move down to meet the lower lid as one soft curved lash line, with smooth skin above it and no open-eye upper eyelashes left above the closed lid. ' +
    'Keep the exact art style, line weight, skin colour, eyebrows, hair, face shape and everything else unchanged. Do not change the mouth. ' +
    '只把双眼闭上：上眼皮自然垂落盖住眼球，原睁眼时的上睫毛随眼皮一同落下合成一条闭眼弧线，闭眼上方恢复干净的眼皮肤色不要残留原上睫毛；画风、线条粗细、肤色、眉毛、头发、脸型和其它地方完全不变，不要改嘴。',
  'Both eyes fully closed, no iris, eye white, or old upper eyelashes left above the closed lid—only smooth closed eyelids with a single lower lash curve. Change nothing else in the picture. ' +
    '双眼完全闭合，看不到瞳孔和眼白，原睁眼上睫毛全部随眼皮落下不残留，上方是干净的闭眼眼皮，只剩一条闭眼睫毛线；画面其它部分一律不改。',
]

function canvas2d(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  return [canvas, ctx]
}

function copyCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const [canvas, ctx] = canvas2d(source.width, source.height)
  ctx.drawImage(source, 0, 0)
  return canvas
}

function pixels(canvas: HTMLCanvasElement): ImageData {
  return canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height)
}

function fillPolygons(ctx: CanvasRenderingContext2D, polygons: Point[][], dx = 0, dy = 0, scale = 1): void {
  ctx.beginPath()
  for (const poly of polygons) {
    poly.forEach((p, i) => {
      const x = (p.x - dx) * scale
      const y = (p.y - dy) * scale
      if (i) ctx.lineTo(x, y)
      else ctx.moveTo(x, y)
    })
    ctx.closePath()
  }
  ctx.fill()
}

/** Strokes a lash curve that thins toward both ends. */
function strokeLash(ctx: CanvasRenderingContext2D, points: Point[], width: number, color: string): void {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineCap = 'round'
  for (let i = 1; i < points.length; i++) {
    const t = i / (points.length - 1)
    ctx.lineWidth = width * (0.35 + 0.65 * Math.sin(Math.PI * t))
    ctx.beginPath()
    ctx.moveTo(points[i - 1].x, points[i - 1].y)
    ctx.lineTo(points[i].x, points[i].y)
    ctx.stroke()
  }
  ctx.restore()
}

/** Closed eyes painted locally, in milliseconds: skin over the openings and a lash line. */
export function proceduralClosedEyes(
  rest: HTMLCanvasElement,
  eyes: EyeShape[],
  brows?: Ellipse[],
): HTMLCanvasElement {
  const out = copyCanvas(rest)
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  const img = ctx.getImageData(0, 0, out.width, out.height)
  const lashes = fillOpenings(img, eyes, brows)
  ctx.putImageData(img, 0, 0)
  for (const lash of lashes) strokeLash(ctx, lash.points, lash.width, lash.color)
  return out
}

/** A closed-eye picture the user supplies, scaled onto the working size. */
export async function closedEyesFromUpload(blob: Blob, width: number, height: number): Promise<HTMLCanvasElement> {
  const source = await canvasFromBlob(blob)
  const [canvas, ctx] = canvas2d(width, height)
  ctx.drawImage(source, 0, 0, width, height)
  return canvas
}

export interface GenerateClosedEyesOptions {
  rest: HTMLCanvasElement
  eyes: EyeShape[]
  brows?: Ellipse[]
  provider: ProviderConfig
  apiKey: string
  model?: string
  signal?: AbortSignal
  onAttempt?: (attempt: number, note?: string) => void
}

export interface GeneratedClosedEyes {
  canvas: HTMLCanvasElement
  check: ClosedEyeCheck
}

/**
 * Asks the image model to close the eyes on a crop around them, lines the
 * result back up, and keeps only the pixels inside the eye areas, so nothing
 * else in the picture can change. Throws when two attempts fail the check.
 */
export async function generateClosedEyes(options: GenerateClosedEyesOptions): Promise<GeneratedClosedEyes> {
  const { rest, eyes, brows, provider } = options
  const polygons = eyes.map((eye, i) => editPolygon(eye, brows?.[i]))
  const all = polygons.flat()
  const xs = all.map((p) => p.x)
  const ys = all.map((p) => p.y)
  const span = Math.max(...xs) - Math.min(...xs)
  const centre = { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2 }
  const guessW = Math.min(rest.width, span * 1.6)
  const target = editSizeForProvider(provider, guessW, guessW * 0.75)
  let cropW = guessW
  let cropH = (cropW * target.height) / target.width
  if (cropH > rest.height) {
    cropH = rest.height
    cropW = (cropH * target.width) / target.height
  }
  const crop = {
    x: Math.round(Math.min(Math.max(0, centre.x - cropW / 2), rest.width - cropW)),
    y: Math.round(Math.min(Math.max(0, centre.y - cropH / 2), rest.height - cropH)),
    w: Math.round(cropW),
    h: Math.round(cropH),
  }

  const [work, workCtx] = canvas2d(target.width, target.height)
  workCtx.fillStyle = '#ffffff'
  workCtx.fillRect(0, 0, target.width, target.height)
  workCtx.drawImage(rest, crop.x, crop.y, crop.w, crop.h, 0, 0, target.width, target.height)
  const image = await canvasToBlob(work)

  let mask: Blob | undefined
  if (provider.kind === 'openai-compatible') {
    // Edit endpoints repaint where the mask is transparent.
    const [maskCanvas, maskCtx] = canvas2d(target.width, target.height)
    maskCtx.fillStyle = '#ffffff'
    maskCtx.fillRect(0, 0, target.width, target.height)
    maskCtx.globalCompositeOperation = 'destination-out'
    fillPolygons(maskCtx, polygons, crop.x, crop.y, target.width / crop.w)
    mask = await canvasToBlob(maskCanvas)
  }

  const [keep, keepCtx] = canvas2d(rest.width, rest.height)
  keepCtx.filter = 'blur(1.5px)'
  keepCtx.fillStyle = '#000'
  fillPolygons(keepCtx, polygons)
  keepCtx.filter = 'none'

  const restPixels = pixels(rest)
  let lastReason = ''
  for (let attempt = 0; attempt < PROMPTS.length; attempt++) {
    options.onAttempt?.(attempt + 1, lastReason || undefined)
    const edited = await editImage({
      provider,
      apiKey: options.apiKey,
      modelOverride: options.model,
      prompt: PROMPTS[attempt],
      size: target.size,
      image,
      mask,
      signal: options.signal,
      promptExtend: false,
    })
    const editedFull = await canvasFromBlob(edited.blob)
    const [editedCrop, editedCtx] = canvas2d(crop.w, crop.h)
    editedCtx.drawImage(editedFull, 0, 0, crop.w, crop.h)
    const [baseCrop, baseCtx] = canvas2d(crop.w, crop.h)
    baseCtx.drawImage(rest, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h)
    const offset = findOffset(baseCrop, editedCrop, { x: 0, y: 0, w: crop.w, h: crop.h }, 12)

    const [patch, patchCtx] = canvas2d(rest.width, rest.height)
    patchCtx.drawImage(editedCrop, crop.x - offset.x, crop.y - offset.y)
    patchCtx.globalCompositeOperation = 'destination-in'
    patchCtx.drawImage(keep, 0, 0)
    const result = copyCanvas(rest)
    const resultCtx = result.getContext('2d', { willReadFrequently: true })!
    resultCtx.drawImage(patch, 0, 0)

    const resultPixels = resultCtx.getImageData(0, 0, result.width, result.height)
    const check = checkClosedEyes(restPixels, resultPixels, eyes)
    if (check.ok) {
      if (cleanRemnantLashes(restPixels, resultPixels, eyes, brows) > 0) {
        resultCtx.putImageData(resultPixels, 0, 0)
      }
      return { canvas: result, check }
    }
    lastReason = check.reason ?? '没有闭上'
  }
  throw new Error(`闭眼图没有通过检查：${lastReason}`)
}
