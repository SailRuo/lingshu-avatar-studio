import { insidePolygon } from '../math'
import { luma, lumaAt, medianRgb, rgbToLab, saturation, type Rgb } from '../pixels'
import { eyeSpacing, type FaceShapes } from '../rig'
import type { Ellipse, EyeShape, Pixels, Point } from '../types'

function bounds(points: Point[]) {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  return { x0, y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 }
}

/** Otsu's threshold over values in 0..max, 64 bins. */
function otsu(values: number[], max: number): number {
  const bins = 64
  const hist = new Array<number>(bins).fill(0)
  for (const v of values) hist[Math.min(bins - 1, Math.floor((v / max) * bins))]++
  const total = values.length
  let sum = 0
  for (let i = 0; i < bins; i++) sum += i * hist[i]
  let sumB = 0
  let wB = 0
  let best = 0
  let at = bins / 2
  for (let i = 0; i < bins; i++) {
    wB += hist[i]
    if (!wB) continue
    const wF = total - wB
    if (!wF) break
    sumB += i * hist[i]
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2
    if (between > best) {
      best = between
      at = i
    }
  }
  return ((at + 1) / bins) * max
}

export interface IrisFit {
  iris: Ellipse
  /** Share of the fitted ellipse, inside the opening, that the dark blob fills. */
  fill: number
}

/**
 * The iris as the largest blob inside the opening that is far from the eye
 * white's colour. The top rows under the upper lid are skipped, since the
 * lashes there are as dark as the iris; when the blob reaches them the top is
 * taken as hidden and the height follows from the width, the way anime irises
 * are drawn.
 */
export function fitIris(img: Pixels, opening: Point[]): IrisFit | null {
  const box = bounds(opening)
  const x0 = Math.max(0, Math.floor(box.x0))
  const y0 = Math.max(0, Math.floor(box.y0))
  const x1 = Math.min(img.width - 1, Math.ceil(box.x0 + box.w))
  const y1 = Math.min(img.height - 1, Math.ceil(box.y0 + box.h))
  const w = x1 - x0 + 1
  const h = y1 - y0 + 1
  if (w < 6 || h < 6) return null

  const inside = new Uint8Array(w * h)
  const colTop = new Array<number>(w).fill(Infinity)
  const colors: Rgb[] = []
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!insidePolygon(opening, x + 0.5, y + 0.5)) continue
      const o = (y * img.width + x) * 4
      if (img.data[o + 3] < 200) continue
      inside[(y - y0) * w + (x - x0)] = 1
      colTop[x - x0] = Math.min(colTop[x - x0], y)
      colors.push([img.data[o], img.data[o + 1], img.data[o + 2]])
    }
  }
  if (colors.length < 30) return null

  const bright = [...colors].sort((a, b) => luma(...b) - luma(...a)).slice(0, Math.max(5, colors.length * 0.2))
  const pale = bright.filter((c) => saturation(...c) < 0.25)
  const white = medianRgb(pale.length >= 5 ? pale : bright)!

  // Lab distance with chroma counted twice: a pale tinted iris is still far
  // from an almost colourless white, even where it is nearly as light.
  const whiteLab = rgbToLab(white)
  const lidBand = 0.12 * box.h
  const dist = new Float32Array(w * h)
  const values: number[] = []
  for (let i = 0; i < w * h; i++) {
    if (!inside[i]) continue
    const x = x0 + (i % w)
    const y = y0 + Math.floor(i / w)
    const o = (y * img.width + x) * 4
    const lab = rgbToLab([img.data[o], img.data[o + 1], img.data[o + 2]])
    const d = Math.hypot(lab[0] - whiteLab[0], 2 * (lab[1] - whiteLab[1]), 2 * (lab[2] - whiteLab[2]))
    dist[i] = d
    values.push(d)
  }
  const threshold = otsu(values, 300)
  const dark = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) {
    if (!inside[i] || dist[i] <= threshold) continue
    const col = i % w
    const y = y0 + Math.floor(i / w)
    if (y < colTop[col] + lidBand) continue
    dark[i] = 1
  }

  const label = new Int32Array(w * h).fill(-1)
  let best: number[] = []
  for (let start = 0; start < w * h; start++) {
    if (!dark[start] || label[start] >= 0) continue
    const blob: number[] = []
    const stack = [start]
    label[start] = start
    while (stack.length) {
      const i = stack.pop()!
      blob.push(i)
      const c = i % w
      for (const j of [c > 0 ? i - 1 : -1, c < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || !dark[j] || label[j] >= 0) continue
        label[j] = start
        stack.push(j)
      }
    }
    if (blob.length > best.length) best = blob
  }
  if (best.length < 20) return null

  const rows = new Map<number, [number, number]>()
  let top = Infinity
  let bottom = -Infinity
  for (const i of best) {
    const x = x0 + (i % w)
    const y = y0 + Math.floor(i / w)
    const span = rows.get(y)
    rows.set(y, span ? [Math.min(span[0], x), Math.max(span[1], x)] : [x, x])
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  const spans = [...rows.values()].map(([a, b]) => ({ width: b - a + 1, center: (a + b + 1) / 2 }))
  const widest = Math.max(...spans.map((s) => s.width))
  const wide = spans.filter((s) => s.width >= widest * 0.85)
  const rx = widest / 2
  const cx = wide.reduce((sum, s) => sum + s.center, 0) / wide.length
  if (rx < box.w * 0.12 || rx > box.w * 0.55) return null

  const lidAtCenter = colTop[Math.min(w - 1, Math.max(0, Math.round(cx - x0)))]
  const topHidden = top <= lidAtCenter + lidBand + 2
  const low = bottom + 1
  let ry: number
  let cy: number
  if (topHidden) {
    ry = 1.2 * rx
    cy = low - ry
  } else {
    ry = Math.min(1.4 * rx, Math.max(rx, (low - top) / 2))
    cy = (top + low) / 2
  }

  let area = 0
  let covered = 0
  for (let i = 0; i < w * h; i++) {
    if (!inside[i]) continue
    const x = x0 + (i % w) + 0.5
    const y = y0 + Math.floor(i / w) + 0.5
    if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 > 1) continue
    area++
    if (dist[i] > threshold) covered++
  }
  return { iris: { cx, cy, rx, ry }, fill: area ? covered / area : 0 }
}

/**
 * The two ends of the drawn mouth line near two rough corner clicks: the
 * outermost dark pixel within reach of each click. Drawn smiles often fade
 * in the middle, so the ends are searched for separately.
 */
export function findMouthLine(
  img: Pixels,
  eyes: [EyeShape, EyeShape],
  near: { left: Point; right: Point },
): { left: Point; right: Point } | null {
  const reach = 0.06 * eyeSpacing(eyes)
  const x0 = Math.max(0, Math.floor(Math.min(near.left.x, near.right.x) - reach))
  const x1 = Math.min(img.width - 1, Math.ceil(Math.max(near.left.x, near.right.x) + reach))
  const y0 = Math.max(0, Math.floor(Math.min(near.left.y, near.right.y) - reach))
  const y1 = Math.min(img.height - 1, Math.ceil(Math.max(near.left.y, near.right.y) + reach))
  if (x1 - x0 < 4) return null

  const lumas: number[] = []
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const o = (y * img.width + x) * 4
      if (img.data[o + 3] > 200) lumas.push(luma(img.data[o], img.data[o + 1], img.data[o + 2]))
    }
  }
  if (lumas.length < 20) return null
  lumas.sort((a, b) => a - b)
  const skin = lumas[Math.floor(lumas.length * 0.6)]

  const end = (click: Point, side: -1 | 1): Point | null => {
    let best: Point | null = null
    for (let y = Math.round(click.y - reach); y <= click.y + reach; y++) {
      for (let x = Math.round(click.x - reach); x <= click.x + reach; x++) {
        if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue
        if (Math.hypot(x - click.x, y - click.y) > reach) continue
        const o = (y * img.width + x) * 4
        if (img.data[o + 3] < 200 || luma(img.data[o], img.data[o + 1], img.data[o + 2]) > skin * 0.7) continue
        if (!best || side * (x - best.x) > 0) best = { x, y }
      }
    }
    return best
  }
  const left = end(near.left, -1)
  const right = end(near.right, 1)
  return left && right ? { left, right: { x: right.x + 1, y: right.y } } : null
}

export interface RefineReport {
  shapes: FaceShapes
  /** What was adjusted, for the note under the editor. */
  changed: string[]
}

/**
 * The eyelid line sometimes sits across the middle of the pupil. Stretch that
 * eye upward, keeping its shape, until the top meets the bright lid under the
 * lashes. An eye whose line is already above the pupil is left as it is.
 */
export function raiseCutOpening(img: Pixels, opening: Point[], iris: Ellipse): Point[] {
  const top = Math.min(...opening.map((p) => p.y))
  const bot = Math.max(...opening.map((p) => p.y))
  if (top <= iris.cy - 0.15 * iris.ry || bot - top < 2) return opening
  const samples: number[] = []
  const x0 = Math.round(iris.cx - iris.rx * 0.3)
  const x1 = Math.round(iris.cx + iris.rx * 0.3)
  for (let y = Math.round(iris.cy + iris.ry * 1.05); y <= iris.cy + iris.ry * 1.5; y++) {
    for (let x = x0; x <= x1; x++) samples.push(lumaAt(img, x, y))
  }
  if (samples.length < 8) return opening
  samples.sort((a, b) => a - b)
  const cut = samples[samples.length >> 1] - 48
  const lids: number[] = []
  const floor = iris.cy - iris.ry
  for (let x = Math.round(iris.cx - iris.rx * 0.35); x <= iris.cx + iris.rx * 0.35; x++) {
    let y = Math.round(iris.cy)
    while (y > floor + 1 && lumaAt(img, x, y - 1) < cut) y--
    lids.push(y)
  }
  if (lids.length < 3) return opening
  lids.sort((a, b) => a - b)
  const lid = Math.max(lids[lids.length >> 1], iris.cy - 0.6 * iris.ry)
  if (lid >= top - 1) return opening
  const span = bot - top
  return opening.map((p) => ({ x: p.x, y: bot - ((bot - p.y) / span) * (bot - lid) }))
}

/** Fits rough drawn-face shapes, from clicks or the anime model: irises on the dark blobs, corners on the mouth line. */
export function refineClickedShapes(img: Pixels, shapes: FaceShapes): RefineReport {
  const changed: string[] = []
  const eyes = shapes.eyes.map((eye) => {
    const fit = fitIris(img, eye.opening)
    const iris = fit && fit.fill > 0.55 ? fit.iris : eye.iris
    const opening = raiseCutOpening(img, eye.opening, iris)
    return { opening, iris, fitted: Boolean(fit && fit.fill > 0.55), raised: opening !== eye.opening }
  })
  if (eyes.some((eye) => eye.raised)) changed.push('眼眶上沿已抬到眼皮下')
  const fitted = eyes.filter((e) => e.fitted).length
  if (fitted === 2) changed.push('瞳孔已自动拟合')
  else if (fitted === 1) changed.push('一只眼的瞳孔没拟合上，请手动拖')
  else changed.push('瞳孔没拟合上，请手动拖')
  const nextEyes = eyes.map(({ opening, iris }) => ({ opening, iris })) as [EyeShape, EyeShape]
  let mouth = shapes.mouth
  const line = findMouthLine(img, nextEyes, shapes.mouth)
  const D = eyeSpacing(nextEyes)
  if (
    line &&
    Math.hypot(line.left.x - mouth.left.x, line.left.y - mouth.left.y) < 0.12 * D &&
    Math.hypot(line.right.x - mouth.right.x, line.right.y - mouth.right.y) < 0.12 * D
  ) {
    mouth = line
    changed.push('嘴角已对齐嘴线')
  }
  return { shapes: { ...shapes, eyes: nextEyes, mouth }, changed }
}
