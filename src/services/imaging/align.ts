import type { Rect } from '../../types/character'
import { createCanvas } from '../cv/masks'

/**
 * Finds how far the edited crop drifted against the base.
 *
 * The model re-renders the whole crop, so the result can be a few pixels
 * off. Matching one stable region is enough to line the patch back up; a full
 * landmark pass would cost more than the drift it removes.
 */
export function findOffset(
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
