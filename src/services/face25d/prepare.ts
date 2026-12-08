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
