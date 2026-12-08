import { ellipseBox, insideEllipse } from './expressionGeometry'
import type { Ellipse, Pixels } from './types'

export interface ExpressionCheck {
  ok: boolean
  /** What the check measured: mean pixel change, or mean redness added. */
  change: number
  reason?: string
}

/** A repaint must really change pixels inside the areas it is allowed to touch. */
export function checkChanged(
  base: Pixels,
  edited: Pixels,
  areas: Ellipse[],
  unchanged = '几乎没变',
): ExpressionCheck {
  let changed = 0
  let total = 0
  let sum = 0
  for (const area of areas) {
    const box = ellipseBox(area)
    const x0 = Math.max(0, Math.floor(box.x))
    const x1 = Math.min(base.width - 1, Math.ceil(box.x + box.w))
    const y0 = Math.max(0, Math.floor(box.y))
    const y1 = Math.min(base.height - 1, Math.ceil(box.y + box.h))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!insideEllipse(area, x + 0.5, y + 0.5)) continue
        const o = (y * base.width + x) * 4
        const d =
          (Math.abs(base.data[o] - edited.data[o]) +
            Math.abs(base.data[o + 1] - edited.data[o + 1]) +
            Math.abs(base.data[o + 2] - edited.data[o + 2])) /
          3
        sum += d
        total++
        if (d > 10) changed++
      }
    }
  }
  if (!total) return { ok: false, change: 0, reason: '找不到要重画的区域' }
  const change = sum / total
  if (changed / total < 0.02) return { ok: false, change, reason: unchanged }
  return { ok: true, change }
}

/** A smile must really move the mouth, not just repaint its shading. */
export function checkSmile(base: Pixels, edited: Pixels, mouth: Ellipse): ExpressionCheck {
  return checkChanged(base, edited, [mouth], '嘴几乎没变')
}

/** Blush must add red to the cheeks without turning them into pink stickers. */
export function checkBlush(base: Pixels, edited: Pixels, cheeks: Ellipse[]): ExpressionCheck {
  let baseRed = 0
  let editedRed = 0
  let total = 0
  for (const cheek of cheeks) {
    const box = ellipseBox(cheek)
    const x0 = Math.max(0, Math.floor(box.x))
    const x1 = Math.min(base.width - 1, Math.ceil(box.x + box.w))
    const y0 = Math.max(0, Math.floor(box.y))
    const y1 = Math.min(base.height - 1, Math.ceil(box.y + box.h))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!insideEllipse(cheek, x + 0.5, y + 0.5)) continue
        const o = (y * base.width + x) * 4
        baseRed += base.data[o] - base.data[o + 1]
        editedRed += edited.data[o] - edited.data[o + 1]
        total++
      }
    }
  }
  if (!total) return { ok: false, change: 0, reason: '找不到脸颊' }
  const change = (editedRed - baseRed) / total
  if (change < 4) return { ok: false, change, reason: '脸颊没有变红' }
  if (change > 90) return { ok: false, change, reason: '腮红过重' }
  return { ok: true, change }
}

function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/** Skin brightness around the mouth, so "dark" means dark for this picture. */
function skinAroundMouth(image: Pixels, mouth: Ellipse): number {
  let sum = 0
  let total = 0
  for (let i = 0; i < 720; i++) {
    const angle = (i / 720) * Math.PI * 2
    const x = Math.round(mouth.cx + Math.cos(angle) * mouth.rx * 1.25)
    const y = Math.round(mouth.cy + Math.sin(angle) * mouth.ry * 1.25)
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue
    const o = (y * image.width + x) * 4
    if (image.data[o + 3] < 200) continue
    sum += luma(image.data[o], image.data[o + 1], image.data[o + 2])
    total++
  }
  if (!total) return 200
  return sum / total
}

/** Share of the mouth ellipse that reads as an opening: darker than the cheek skin. */
export function mouthCavityShare(image: Pixels, mouth: Ellipse, skin: number): number {
  const box = ellipseBox(mouth)
  const x0 = Math.max(0, Math.floor(box.x))
  const x1 = Math.min(image.width - 1, Math.ceil(box.x + box.w))
  const y0 = Math.max(0, Math.floor(box.y))
  const y1 = Math.min(image.height - 1, Math.ceil(box.y + box.h))
  let dark = 0
  let total = 0
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!insideEllipse(mouth, x + 0.5, y + 0.5)) continue
      const o = (y * image.width + x) * 4
      total++
      if (luma(image.data[o], image.data[o + 1], image.data[o + 2]) < skin - 35) dark++
    }
  }
  return total ? dark / total : 0
}

/**
 * A mouth picture must open the mouth more than the closed picture does.
 * `minGrowth` rises with the state, so the wide picture cannot pass by
 * repainting the shading of a barely parted mouth.
 */
export function checkMouthFrame(
  base: Pixels,
  edited: Pixels,
  mouth: Ellipse,
  minGrowth: number,
): ExpressionCheck {
  const skin = skinAroundMouth(base, mouth)
  const before = mouthCavityShare(base, mouth, skin)
  const after = mouthCavityShare(edited, mouth, skin)
  const change = after - before
  if (change < minGrowth) return { ok: false, change, reason: '嘴没有张开' }
  const drop = lipDarkening(base, edited, mouth)
  if (drop > 40) return { ok: false, change: drop, reason: '嘴唇变深了' }
  return { ok: true, change }
}

/**
 * How much darker the coloured lips got, in luma. The mouth interior is near
 * black and is left out; a drop past 40 is a repainted lipstick, which reads
 * purple on a pale face.
 */
function lipDarkening(base: Pixels, edited: Pixels, mouth: Ellipse): number {
  const quartile = (image: Pixels) => {
    const box = ellipseBox(mouth)
    const lumas: number[] = []
    const x0 = Math.max(0, Math.floor(box.x))
    const x1 = Math.min(image.width - 1, Math.ceil(box.x + box.w))
    const y0 = Math.max(0, Math.floor(box.y))
    const y1 = Math.min(image.height - 1, Math.ceil(box.y + box.h))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!insideEllipse(mouth, x + 0.5, y + 0.5)) continue
        const o = (y * image.width + x) * 4
        const r = image.data[o]
        const g = image.data[o + 1]
        const b = image.data[o + 2]
        const v = luma(r, g, b)
        if (r < g + 20 || r < b + 6 || v < 50 || v > 200) continue
        lumas.push(v)
      }
    }
    if (lumas.length < 20) return null
    lumas.sort((a, b) => a - b)
    return lumas[lumas.length >> 2]
  }
  const from = quartile(base)
  const to = quartile(edited)
  if (from == null || to == null) return 0
  return from - to
}
