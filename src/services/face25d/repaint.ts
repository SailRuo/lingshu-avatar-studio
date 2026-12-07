import type { ProviderConfig } from '../../types/provider'
import { findOffset } from '../imaging/align'
import { canvasFromBlob, canvasToBlob } from '../imaging/canvas'
import { editImage } from '../providers/image'
import { editSizeForProvider } from '../providers/imageSizes'
import { areaMask } from './expressionGeometry'
import type { ExpressionCheck } from './expressionChecks'
import { clamp } from './math'
import type { Ellipse, Pixels } from './types'

interface Crop {
  x: number
  y: number
  w: number
  h: number
}

export interface RepaintOptions {
  /** The whole picture to edit from. */
  rest: HTMLCanvasElement
  /** The only areas the edit may change; also the mask the result is pasted back through. */
  targets: Ellipse[]
  /** Centre and width (picture pixels) of the crop sent to the model. */
  span: { x: number; y: number; width: number }
  provider: ProviderConfig
  apiKey: string
  model?: string
  /** Tried in order; a failed check moves to the next one. */
  prompts: string[]
  signal?: AbortSignal
  onAttempt?: (attempt: number, note?: string) => void
  /** Judges the pasted-back picture; only an accepted result is returned. */
  accept: (result: HTMLCanvasElement, resultPixels: Pixels, basePixels: Pixels) => ExpressionCheck
}

export interface RepaintResult {
  canvas: HTMLCanvasElement
  check: ExpressionCheck
}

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

export function pixelsOf(canvas: HTMLCanvasElement): Pixels {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

/** The picture area to send, centred on the region and matching the edit size. */
function cropAround(
  rest: HTMLCanvasElement,
  centreX: number,
  centreY: number,
  wantWidth: number,
  aspect: number,
): Crop {
  let w = Math.min(rest.width, wantWidth)
  let h = w / aspect
  if (h > rest.height) {
    h = rest.height
    w = h * aspect
  }
  return {
    x: Math.round(clamp(centreX - w / 2, 0, Math.max(0, rest.width - w))),
    y: Math.round(clamp(centreY - h / 2, 0, Math.max(0, rest.height - h))),
    w: Math.round(w),
    h: Math.round(h),
  }
}

/**
 * Asks the image model to repaint one area, lines the result back up against
 * the base picture, and keeps only the pixels inside that area, so nothing
 * else can change. Throws when every prompt fails its check.
 */
export async function repaintArea(options: RepaintOptions): Promise<RepaintResult> {
  const { rest, targets, provider } = options
  if (!targets.length) throw new Error('这张图里找不到要重画的区域。')

  const target = editSizeForProvider(provider, options.span.width, Math.max(1, options.span.width * 0.8))
  const crop = cropAround(rest, options.span.x, options.span.y, options.span.width, target.width / target.height)

  const [work, workCtx] = canvas2d(target.width, target.height)
  workCtx.fillStyle = '#ffffff'
  workCtx.fillRect(0, 0, target.width, target.height)
  workCtx.drawImage(rest, crop.x, crop.y, crop.w, crop.h, 0, 0, target.width, target.height)
  const image = await canvasToBlob(work)

  let mask: Blob | undefined
  if (provider.kind === 'openai-compatible') {
    // Edit endpoints repaint where the mask is transparent.
    const maskCanvas = areaMask(
      target.width,
      target.height,
      targets,
      0,
      crop.x,
      crop.y,
      target.width / crop.w,
      target.height / crop.h,
    )
    const [inverse, inverseCtx] = canvas2d(target.width, target.height)
    inverseCtx.fillStyle = '#ffffff'
    inverseCtx.fillRect(0, 0, target.width, target.height)
    inverseCtx.globalCompositeOperation = 'destination-out'
    inverseCtx.drawImage(maskCanvas, 0, 0)
    mask = await canvasToBlob(inverse)
  }

  const keep = areaMask(rest.width, rest.height, targets, 1.5)
  const basePixels = pixelsOf(rest)
  let lastReason = ''
  for (let attempt = 0; attempt < options.prompts.length; attempt++) {
    options.onAttempt?.(attempt + 1, lastReason || undefined)
    const edited = await editImage({
      provider,
      apiKey: options.apiKey,
      modelOverride: options.model,
      prompt: options.prompts[attempt],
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
    result.getContext('2d')!.drawImage(patch, 0, 0)

    const resultPixels = pixelsOf(result)
    const check = options.accept(result, resultPixels, basePixels)
    if (check.ok) return { canvas: result, check }
    lastReason = check.reason ?? '没有看出变化'
  }
  throw new Error(`模型生成的图没有通过检查：${lastReason}`)
}
