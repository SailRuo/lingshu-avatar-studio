import { buildMattingForeground } from '../cv/matting/rmbg'
import { foregroundFromSegmentation, type Mask } from '../cv/masks'
import { segmentImage } from '../cv/segmenter'
import { hairByColour, membershipFrom, type HairMembership } from './derive/hairWeights'
import { pixelsOf } from './pixels'
import type { FaceRig } from './types'

/** Long side of the working picture; every coordinate in a rig is in these pixels. */
export const WORK_SIDE = 1024

/** Decodes the picture upright and scales it so the long side is `WORK_SIDE`. */
export async function loadWorkImage(blob: Blob, side = WORK_SIDE): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
  const scale = side / Math.max(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return canvas
}

export function hasTransparency(canvas: HTMLCanvasElement): boolean {
  const data = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height).data
  let clear = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) clear++
  return clear > (data.length / 4) * 0.02
}

/** The background colour when all four corners share one, as on a plain studio or white illustration backdrop. */
function flatCorners(canvas: HTMLCanvasElement): number[] | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const size = Math.max(4, Math.round(Math.min(canvas.width, canvas.height) * 0.04))
  const means = [
    [0, 0],
    [canvas.width - size, 0],
    [0, canvas.height - size],
    [canvas.width - size, canvas.height - size],
  ].map(([x, y]) => {
    const d = ctx.getImageData(x, y, size, size).data
    const m = [0, 0, 0]
    for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) m[c] += d[i + c]
    return m.map((v) => v / (d.length / 4))
  })
  const flat = means.every((m) => Math.hypot(m[0] - means[0][0], m[1] - means[0][1], m[2] - means[0][2]) < 18)
  return flat ? means[0] : null
}

/**
 * Background as the backdrop-coloured pixels connected to the picture's edge.
 * White inside the character (eye whites, highlights, an apron) is not
 * reachable from the edge and stays. Edges get a one pixel soft step.
 */
function foregroundFromBackdrop(canvas: HTMLCanvasElement, backdrop: number[], tolerance = 30): Mask | null {
  const { width, height } = canvas
  const data = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height).data
  const bg = new Uint8Array(width * height)
  const near = (i: number) =>
    Math.hypot(data[i * 4] - backdrop[0], data[i * 4 + 1] - backdrop[1], data[i * 4 + 2] - backdrop[2]) < tolerance
  const stack: number[] = []
  const push = (i: number) => {
    if (!bg[i] && near(i)) {
      bg[i] = 1
      stack.push(i)
    }
  }
  for (let x = 0; x < width; x++) {
    push(x)
    push((height - 1) * width + x)
  }
  for (let y = 0; y < height; y++) {
    push(y * width)
    push(y * width + width - 1)
  }
  while (stack.length) {
    const i = stack.pop()!
    const x = i % width
    if (x > 0) push(i - 1)
    if (x < width - 1) push(i + 1)
    if (i >= width) push(i - width)
    if (i < width * (height - 1)) push(i + width)
  }
  const mask = { width, height, data: new Uint8Array(width * height) }
  let kept = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0
      let n = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          const yy = y + dy
          if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue
          sum += bg[yy * width + xx] ? 0 : 255
          n++
        }
      }
      const v = Math.round(sum / n)
      mask.data[y * width + x] = v
      if (v > 127) kept++
    }
  }
  const share = kept / (width * height)
  return share > 0.04 && share < 0.97 ? mask : null
}

/**
 * Cuts the character out so the background does not stretch when the head
 * moves: the imported matting model if there is one, otherwise person
 * segmentation, otherwise a flat background colour key.
 */
export async function findForeground(canvas: HTMLCanvasElement): Promise<{ mask: Mask; method: string } | null> {
  let mask: Mask | null = null
  let method = ''
  try {
    mask = await buildMattingForeground(canvas)
    method = 'RMBG 抠图'
  } catch (err) {
    console.warn('[face25d] matting failed', err)
  }
  const backdrop = mask ? null : flatCorners(canvas)
  if (backdrop) {
    mask = foregroundFromBackdrop(canvas, backdrop)
    method = '纯色背景'
  }
  if (!mask) {
    const seg = await segmentImage(canvas)
    if (seg) {
      mask = foregroundFromSegmentation(seg, canvas.width, canvas.height)
      method = '人像分割'
    }
  }
  return mask ? { mask, method } : null
}

/** A copy of the picture with everything outside the mask made transparent. */
export function applyForeground(canvas: HTMLCanvasElement, mask: Mask): HTMLCanvasElement {
  const out = document.createElement('canvas')
  out.width = canvas.width
  out.height = canvas.height
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(canvas, 0, 0)
  const img = ctx.getImageData(0, 0, out.width, out.height)
  for (let i = 0; i < mask.data.length; i++) img.data[i * 4 + 3] = Math.min(img.data[i * 4 + 3], mask.data[i])
  ctx.putImageData(img, 0, 0)
  return out
}

/**
 * Which mesh vertices are hair. Photos go to the person segmenter's hair
 * class first; drawings to hair by colour, which the segmenter does not
 * understand. Each falls back to the other.
 */
export async function findHair(
  canvas: HTMLCanvasElement,
  rig: FaceRig,
  photo: boolean,
): Promise<{ member: HairMembership; method: string } | null> {
  const bySegmenter = async () => {
    const seg = await segmentImage(canvas).catch(() => null)
    const hairIndex = seg?.labels.findIndex((label) => label.toLowerCase().includes('hair')) ?? -1
    if (!seg || hairIndex < 0) return null
    const member = membershipFrom(rig, (x, y) => {
      const sx = Math.min(seg.width - 1, Math.max(0, Math.floor((x / rig.width) * seg.width)))
      const sy = Math.min(seg.height - 1, Math.max(0, Math.floor((y / rig.height) * seg.height)))
      return seg.categories[sy * seg.width + sx] === hairIndex
    })
    return member.reduce((n, v) => n + v, 0) >= 30 ? { member, method: '人像分割' } : null
  }
  const byColour = () => {
    const member = hairByColour(pixelsOf(canvas), rig)
    return member ? { member, method: '按颜色' } : null
  }
  return photo ? ((await bySegmenter()) ?? byColour()) : (byColour() ?? (await bySegmenter()))
}

/** The lowest row the character reaches; the picture's bottom when it is not cut out. */
export function foregroundBottom(canvas: HTMLCanvasElement): number {
  const { width, height } = canvas
  const data = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height).data
  for (let y = height - 1; y > 0; y--) {
    let solid = 0
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 127) solid++
    if (solid > width * 0.01) return y + 1
  }
  return height
}
