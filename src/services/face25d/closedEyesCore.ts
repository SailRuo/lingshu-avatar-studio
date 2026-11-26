import { shrinkRing } from './detect/mediapipe'
import { coverage, insidePolygon } from './math'
import type { EyeShape, Pixels, Point } from './types'

export function openingHeight(eye: EyeShape): number {
  const ys = eye.opening.map((p) => p.y)
  return Math.max(...ys) - Math.min(...ys)
}

/** The area an eye edit may touch: the opening grown to cover the lashes and lids. */
export function editPolygon(eye: EyeShape): Point[] {
  return shrinkRing(eye.opening, -0.35 * openingHeight(eye))
}

export interface ClosedEyeCheck {
  ok: boolean
  /** Share of the old iris area that still looks like the iris, 0..1. */
  irisLeft: number
  /** Mean change inside the openings, 0..255. */
  change: number
  reason?: string
}

/**
 * Whether an edit really closed the eyes: inside each opening the iris colour
 * is gone and the pixels changed. Both pictures are the same size.
 */
export function checkClosedEyes(open: Pixels, closed: Pixels, eyes: EyeShape[]): ClosedEyeCheck {
  let irisPixels = 0
  let irisLeft = 0
  let changed = 0
  let changeSum = 0
  for (const eye of eyes) {
    const { iris, opening } = eye
    const x0 = Math.max(0, Math.floor(Math.min(...opening.map((p) => p.x))))
    const x1 = Math.min(open.width - 1, Math.ceil(Math.max(...opening.map((p) => p.x))))
    const y0 = Math.max(0, Math.floor(Math.min(...opening.map((p) => p.y))))
    const y1 = Math.min(open.height - 1, Math.ceil(Math.max(...opening.map((p) => p.y))))
    const mean = [0, 0, 0]
    const cells: number[] = []
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!insidePolygon(opening, x + 0.5, y + 0.5)) continue
        const o = (y * open.width + x) * 4
        changeSum +=
          (Math.abs(open.data[o] - closed.data[o]) +
            Math.abs(open.data[o + 1] - closed.data[o + 1]) +
            Math.abs(open.data[o + 2] - closed.data[o + 2])) /
          3
        changed++
        if (Math.hypot((x + 0.5 - iris.cx) / iris.rx, (y + 0.5 - iris.cy) / iris.ry) > 0.8) continue
        cells.push(o)
        for (let c = 0; c < 3; c++) mean[c] += open.data[o + c]
      }
    }
    if (!cells.length) continue
    for (let c = 0; c < 3; c++) mean[c] /= cells.length
    for (const o of cells) {
      const d = Math.hypot(closed.data[o] - mean[0], closed.data[o + 1] - mean[1], closed.data[o + 2] - mean[2])
      if (d < 40) irisLeft++
    }
    irisPixels += cells.length
  }
  const left = irisPixels ? irisLeft / irisPixels : 0
  const change = changed ? changeSum / changed : 0
  if (change < 12) return { ok: false, irisLeft: left, change, reason: '眼睛几乎没变' }
  if (left > 0.25) return { ok: false, irisLeft: left, change, reason: '瞳孔还在' }
  return { ok: true, irisLeft: left, change }
}

/** Upper and lower lid height at column x, from the opening outline. */
function lidsAt(opening: Point[], x: number): [number, number] | null {
  let top = Infinity
  let bottom = -Infinity
  for (let i = 0, j = opening.length - 1; i < opening.length; j = i++) {
    const a = opening[i]
    const b = opening[j]
    if ((a.x <= x && b.x >= x) || (b.x <= x && a.x >= x)) {
      const y = a.x === b.x ? Math.min(a.y, b.y) : a.y + ((x - a.x) * (b.y - a.y)) / (b.x - a.x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  return top < bottom ? [top, bottom] : null
}

/** Median of the darkest tenth of the pixels just above the opening: the lash colour. */
export function sampleLashColor(image: Pixels, eye: EyeShape): [number, number, number] {
  const ring = shrinkRing(eye.opening, -0.15 * openingHeight(eye))
  const xs = ring.map((p) => p.x)
  const values: number[][] = []
  for (let x = Math.floor(Math.min(...xs)); x <= Math.ceil(Math.max(...xs)); x++) {
    const outer = lidsAt(ring, x)
    const inner = lidsAt(eye.opening, x)
    if (!outer || !inner) continue
    for (let y = Math.floor(outer[0]); y < inner[0]; y++) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue
      const o = (y * image.width + x) * 4
      values.push([image.data[o], image.data[o + 1], image.data[o + 2]])
    }
  }
  if (!values.length) return [40, 30, 34]
  values.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))
  return values[Math.floor(values.length * 0.05)] as [number, number, number]
}

/**
 * Skin colour under the eye: the lighter half of a band below the lower lash,
 * so blush and lash shadow do not tint the closed lid.
 */
export function sampleSkinBelow(image: Pixels, eye: EyeShape): [number, number, number] {
  const height = openingHeight(eye)
  const xs = eye.opening.map((p) => p.x)
  const left = Math.min(...xs)
  const right = Math.max(...xs)
  const values: number[][] = []
  for (let x = Math.ceil(left + (right - left) * 0.15); x <= right - (right - left) * 0.15; x++) {
    const lids = lidsAt(eye.opening, x)
    if (!lids) continue
    for (let y = Math.round(lids[1] + height * 0.25); y <= lids[1] + height * 0.5; y++) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue
      const o = (y * image.width + x) * 4
      if (image.data[o + 3] < 200) continue
      values.push([image.data[o], image.data[o + 1], image.data[o + 2]])
    }
  }
  if (!values.length) return [236, 214, 200]
  values.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))
  return values[Math.floor(values.length * 0.75)] as [number, number, number]
}

/**
 * Skin colour between the eyes, at eye height: plain face skin in both
 * illustrations and photos, clear of blush and lash shadow.
 */
export function sampleSkinBetween(image: Pixels, eyes: EyeShape[]): [number, number, number] | null {
  if (eyes.length < 2) return null
  const [a, b] = eyes[0].iris.cx < eyes[1].iris.cx ? eyes : [eyes[1], eyes[0]]
  const innerA = Math.max(...a.opening.map((p) => p.x))
  const innerB = Math.min(...b.opening.map((p) => p.x))
  if (innerB - innerA < 6) return null
  const height = (openingHeight(a) + openingHeight(b)) / 2
  const cy = (a.iris.cy + b.iris.cy) / 2
  const values: number[][] = []
  for (let y = Math.round(cy - 0.1 * height); y <= cy + 0.4 * height; y++) {
    for (let x = Math.round(innerA + (innerB - innerA) * 0.3); x <= innerA + (innerB - innerA) * 0.7; x++) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue
      const o = (y * image.width + x) * 4
      if (image.data[o + 3] < 200) continue
      values.push([image.data[o], image.data[o + 1], image.data[o + 2]])
    }
  }
  if (values.length < 10) return null
  values.sort((p, q) => p[0] + p[1] + p[2] - (q[0] + q[1] + q[2]))
  return values[Math.floor(values.length * 0.6)] as [number, number, number]
}

/**
 * Closed eyes without a model: each opening and its lash band is covered with
 * face skin, and a lash line is drawn where the lids meet, sagging a little in
 * the middle. Returns the lash curves for the caller to stroke.
 */
export function fillOpenings(image: Pixels, eyes: EyeShape[]): Array<{ points: Point[]; width: number; color: string }> {
  const lashes: Array<{ points: Point[]; width: number; color: string }> = []
  const between = sampleSkinBetween(image, eyes)
  for (const eye of eyes) {
    const lash = sampleLashColor(image, eye)
    const skin = between ?? sampleSkinBelow(image, eye)
    const height = openingHeight(eye)
    const lid = shrinkRing(eye.opening, -0.2 * height)
    const ys = lid.map((p) => p.y)
    const top = Math.min(...ys)
    const bottom = Math.max(...ys)
    const xs = lid.map((p) => p.x)
    const x0 = Math.max(0, Math.floor(Math.min(...xs)))
    const x1 = Math.min(image.width - 1, Math.ceil(Math.max(...xs)))
    // Around the opening only the dark lash is covered, so hair over the lids stays.
    const lashBelow = (skin[0] + skin[1] + skin[2]) * 0.5
    for (let y = Math.max(0, Math.floor(top)); y <= Math.min(image.height - 1, Math.ceil(bottom)); y++) {
      const shade = 0.94 + 0.06 * ((y - top) / Math.max(1, bottom - top))
      for (let x = x0; x <= x1; x++) {
        const o = (y * image.width + x) * 4
        const inOpening = coverage((px, py) => insidePolygon(eye.opening, px, py), x, y)
        const dark = image.data[o] + image.data[o + 1] + image.data[o + 2] < lashBelow
        const k = Math.max(inOpening, dark ? coverage((px, py) => insidePolygon(lid, px, py), x, y) : 0)
        if (!k) continue
        for (let c = 0; c < 3; c++) image.data[o + c] = image.data[o + c] * (1 - k) + skin[c] * shade * k
        image.data[o + 3] = Math.max(image.data[o + 3], 255 * k)
      }
    }
    const openXs = eye.opening.map((p) => p.x)
    const left = Math.min(...openXs)
    const right = Math.max(...openXs)
    const curve: Point[] = []
    for (let x = Math.ceil(left); x <= right; x++) {
      const inner = lidsAt(eye.opening, x + 0.5)
      if (!inner) continue
      const t = (x - left) / Math.max(1, right - left)
      curve.push({ x: x + 0.5, y: inner[0] + (inner[1] - inner[0]) * 0.5 + 0.12 * height * Math.sin(Math.PI * t) })
    }
    if (curve.length > 2) {
      lashes.push({
        points: curve,
        width: Math.max(1.5, height * 0.08),
        color: `rgb(${lash[0]}, ${lash[1]}, ${lash[2]})`,
      })
    }
  }
  return lashes
}
