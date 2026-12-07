import { shrinkRing } from './detect/mediapipe'
import { coverage, insidePolygon } from './math'
import type { Ellipse, EyeShape, Pixels, Point } from './types'

export function openingHeight(eye: EyeShape): number {
  const ys = eye.opening.map((p) => p.y)
  return Math.max(...ys) - Math.min(...ys)
}

export function openingWidth(eye: EyeShape): number {
  const xs = eye.opening.map((p) => p.x)
  return Math.max(...xs) - Math.min(...xs)
}

/**
 * The area a closed-eye edit and playback stamp cover: grown along outward
 * normals so tall upper lashes, lid creases and winged outer corners are all
 * replaced, while staying below the eyebrow when one is known.
 */
export function editPolygon(eye: EyeShape, brow?: Ellipse): Point[] {
  const opening = eye.opening
  const n = opening.length
  if (n < 3) return shrinkRing(opening, -0.35 * openingHeight(eye))
  const h = openingHeight(eye)
  const w = openingWidth(eye)
  const expandUp = Math.max(0.75 * h, 0.36 * w)
  const expandX = Math.max(0.55 * h, 0.3 * w)
  const expandDown = Math.max(0.35 * h, 0.16 * w)
  const cx = opening.reduce((sum, p) => sum + p.x, 0) / n
  const cy = opening.reduce((sum, p) => sum + p.y, 0) / n
  let signedArea = 0
  for (let i = 0; i < n; i++) {
    const a = opening[i]
    const b = opening[(i + 1) % n]
    signedArea += a.x * b.y - b.x * a.y
  }
  const sign = signedArea >= 0 ? 1 : -1
  return opening.map((p, i) => {
    const prev = opening[(i - 1 + n) % n]
    const next = opening[(i + 1) % n]
    let nx = sign * (next.y - prev.y)
    let ny = sign * -(next.x - prev.x)
    const len = Math.hypot(nx, ny)
    if (len > 1e-6) {
      nx /= len
      ny /= len
    } else {
      const dx = p.x - cx
      const dy = p.y - cy
      const d = Math.hypot(dx, dy) || 1
      nx = dx / d
      ny = dy / d
    }
    const x = p.x + nx * expandX
    let y = p.y + ny * (ny < 0 ? expandUp : expandDown)
    if (brow && ny < 0) {
      const bx = (x - brow.cx) / Math.max(1, brow.rx * 1.15)
      if (Math.abs(bx) < 1) {
        const browEdge = brow.cy + brow.ry * 0.45 * Math.sqrt(1 - bx * bx)
        if (y < browEdge && browEdge < p.y - 0.15 * h) y = browEdge
      }
    }
    return { x, y }
  })
}

/**
 * Where the closed-eye picture is pasted at playback: matches `editPolygon` so
 * generated and uploaded closed-eye plates both cover the open upper lashes and
 * winged corners without touching the eyebrow.
 */
export function closedEyeStamp(eye: EyeShape, brow?: Ellipse): Point[] {
  return editPolygon(eye, brow)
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
export function fillOpenings(
  image: Pixels,
  eyes: EyeShape[],
  brows?: Ellipse[],
): Array<{ points: Point[]; width: number; color: string }> {
  const lashes: Array<{ points: Point[]; width: number; color: string }> = []
  const between = sampleSkinBetween(image, eyes)
  for (let i = 0; i < eyes.length; i++) {
    const eye = eyes[i]
    const lash = sampleLashColor(image, eye)
    const skin = between ?? sampleSkinBelow(image, eye)
    const height = openingHeight(eye)
    const lid = editPolygon(eye, brows?.[i])
    const ys = lid.map((p) => p.y)
    const top = Math.min(...ys)
    const bottom = Math.max(...ys)
    const xs = lid.map((p) => p.x)
    const x0 = Math.max(0, Math.floor(Math.min(...xs)))
    const x1 = Math.min(image.width - 1, Math.ceil(Math.max(...xs)))
    // Around the opening only the dark lash is covered, so hair over the lids stays.
    const lashBelow = (skin[0] + skin[1] + skin[2]) * 0.72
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

/**
 * Cleans open-eye upper lash remnants left behind in a closed-eye plate whose
 * paste mask clipped the tall upper lashes: looks for dark pixels in `rest`
 * that stayed dark in `closed`, sit directly contiguous to the replaced closed
 * lid skin, and are bounded above by skin (leaving crossing bangs untouched).
 */
export function cleanRemnantLashes(
  open: Pixels,
  closed: Pixels,
  eyes: EyeShape[],
  brows?: Ellipse[],
): number {
  const { width: W, height: H } = closed
  if (open.width !== W || open.height !== H) return 0
  const lumaAt = (data: Uint8ClampedArray, gx: number, gy: number) => {
    const o = (gy * W + gx) * 4
    return data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114
  }
  const origClosed = new Uint8ClampedArray(closed.data)
  let cleanedTotal = 0

  for (let ei = 0; ei < eyes.length; ei++) {
    const eye = eyes[ei]
    const h = openingHeight(eye)
    const w = openingWidth(eye)
    if (h < 2 || w < 2) continue
    const n = eye.opening.length
    const cx = eye.opening.reduce((s, p) => s + p.x, 0) / n
    const cy = eye.opening.reduce((s, p) => s + p.y, 0) / n
    const outer = editPolygon(eye, brows?.[ei])
    const xs = outer.map((p) => p.x)
    const ys = outer.map((p) => p.y)
    const x0 = Math.max(0, Math.floor(Math.min(...xs)))
    const x1 = Math.min(W - 1, Math.ceil(Math.max(...xs)))
    const y0 = Math.max(0, Math.floor(Math.min(...ys)))
    const y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)))
    const bw = x1 - x0 + 1
    const bh = y1 - y0 + 1
    if (bw < 3 || bh < 3) continue

    const lidSamples: Array<[number, number, number]> = []
    for (let y = y0; y <= y1; y++) {
      if (y > cy + 0.1 * h) continue
      for (let x = x0; x <= x1; x++) {
        if (!insidePolygon(eye.opening, x + 0.5, y + 0.5)) continue
        const o = (y * W + x) * 4
        if (origClosed[o + 3] < 200) continue
        lidSamples.push([origClosed[o], origClosed[o + 1], origClosed[o + 2]])
      }
    }
    if (lidSamples.length < 8) continue
    lidSamples.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))
    const skin = lidSamples[Math.floor(lidSamples.length * 0.65)]
    const skinLuma = skin[0] * 0.299 + skin[1] * 0.587 + skin[2] * 0.114

    const leftPt = eye.opening.reduce((a, b) => (b.x < a.x ? b : a))
    const rightPt = eye.opening.reduce((a, b) => (b.x > a.x ? b : a))
    const axisDx = rightPt.x - leftPt.x
    const axisDy = rightPt.y - leftPt.y
    const axisLen = Math.hypot(axisDx, axisDy) || 1
    let upX = axisDy / axisLen
    let upY = -axisDx / axisLen
    if (upY > 0) {
      upX = -upX
      upY = -upY
    }

    const isSkinLike = (data: Uint8ClampedArray, gx: number, gy: number) => {
      if (gx < 0 || gy < 0 || gx >= W || gy >= H) return false
      const o = (gy * W + gx) * 4
      if (data[o + 3] < 200) return false
      const luma = data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114
      const dist = Math.hypot(data[o] - skin[0], data[o + 1] - skin[1], data[o + 2] - skin[2])
      return luma >= skinLuma * 0.88 && dist < 48
    }

    const isReplacedDark = (gx: number, gy: number) => {
      if (gx < 0 || gy < 0 || gx >= W || gy >= H) return false
      const o = (gy * W + gx) * 4
      const diff =
        (Math.abs(open.data[o] - origClosed[o]) +
          Math.abs(open.data[o + 1] - origClosed[o + 1]) +
          Math.abs(open.data[o + 2] - origClosed[o + 2])) /
        3
      return diff > 16 && isSkinLike(origClosed, gx, gy) && lumaAt(open.data, gx, gy) < skinLuma * 0.72
    }

    const mask = new Float32Array(bw * bh)
    const maxUp = Math.ceil(Math.max(0.55 * h, 0.28 * w))
    const maxIn = Math.ceil(Math.max(0.55 * h, 0.3 * w))
    const cosA = Math.cos(0.35)
    const sinA = Math.sin(0.35)
    const upDirs: Array<[number, number]> = [
      [upX, upY],
      [upX * cosA - upY * sinA, upX * sinA + upY * cosA],
      [upX * cosA + upY * sinA, -upX * sinA + upY * cosA],
    ]

    for (let ly = 0; ly < bh; ly++) {
      const gy = y0 + ly
      for (let lx = 0; lx < bw; lx++) {
        const gx = x0 + lx
        if (!insidePolygon(outer, gx + 0.5, gy + 0.5)) continue
        if (insidePolygon(eye.opening, gx + 0.5, gy + 0.5)) continue
        const rel = (gx - cx) * upX + (gy - cy) * upY
        if (rel < -0.1 * h) continue
        if (isSkinLike(origClosed, gx, gy)) continue

        const rL = lumaAt(open.data, gx, gy)
        const cL = lumaAt(origClosed, gx, gy)
        if (rL >= skinLuma * 0.9) continue
        if (cL < rL - 12) continue

        const rdx = gx - cx
        const rdy = gy - cy
        const rlen = Math.hypot(rdx, rdy) || 1
        const dirX = rdx / rlen
        const dirY = rdy / rlen

        let connected = false
        for (const [ix, iy] of [
          [-upX, -upY],
          [-dirX, -dirY],
        ] as const) {
          let skinGap = 0
          for (let s = 1; s <= maxIn; s++) {
            const tx = Math.round(gx + ix * s)
            const ty = Math.round(gy + iy * s)
            if (tx < 0 || ty < 0 || tx >= W || ty >= H) break
            if (isReplacedDark(tx, ty)) {
              connected = true
              break
            }
            if (isSkinLike(open.data, tx, ty)) {
              skinGap++
              if (skinGap > 2) break
            } else {
              skinGap = 0
            }
          }
          if (connected) break
        }
        if (!connected) continue

        let straightSkin = false
        for (let s = 1; s <= maxUp; s++) {
          const ax = Math.round(gx + upX * s)
          const ay = Math.round(gy + upY * s)
          const ax2 = Math.round(gx + upX * (s + 1))
          const ay2 = Math.round(gy + upY * (s + 1))
          if (isSkinLike(origClosed, ax, ay) && isSkinLike(origClosed, ax2, ay2)) {
            straightSkin = true
            break
          }
        }
        if (!straightSkin) continue

        let skinRays = 0
        for (const [dx, dy] of upDirs) {
          for (let s = 1; s <= maxUp; s++) {
            const ax = Math.round(gx + dx * s)
            const ay = Math.round(gy + dy * s)
            const ax2 = Math.round(gx + dx * (s + 1))
            const ay2 = Math.round(gy + dy * (s + 1))
            if (isSkinLike(origClosed, ax, ay) && isSkinLike(origClosed, ax2, ay2)) {
              skinRays++
              break
            }
          }
        }
        if (skinRays >= 2) mask[ly * bw + lx] = 1
      }
    }

    const soft = new Float32Array(mask)
    for (let ly = 1; ly < bh - 1; ly++) {
      for (let lx = 1; lx < bw - 1; lx++) {
        const idx = ly * bw + lx
        if (mask[idx] > 0) continue
        const gx = x0 + lx
        const gy = y0 + ly
        if (lumaAt(origClosed, gx, gy) < lumaAt(open.data, gx, gy) - 12) continue
        if (mask[idx - 1] || mask[idx + 1] || mask[idx - bw] || mask[idx + bw]) soft[idx] = 0.75
      }
    }

    for (let ly = 0; ly < bh; ly++) {
      const gy = y0 + ly
      for (let lx = 0; lx < bw; lx++) {
        const k = soft[ly * bw + lx]
        if (!k) continue
        const gx = x0 + lx
        let below: [number, number, number] | null = null
        let belowD = 0
        for (let s = 1; s <= maxIn + 6; s++) {
          const tx = Math.round(gx - upX * s)
          const ty = Math.round(gy - upY * s)
          const tlx = tx - x0
          const tly = ty - y0
          if (tlx >= 0 && tly >= 0 && tlx < bw && tly < bh && soft[tly * bw + tlx] > 0.5) continue
          if (isSkinLike(origClosed, tx, ty)) {
            const o = (ty * W + tx) * 4
            below = [origClosed[o], origClosed[o + 1], origClosed[o + 2]]
            belowD = s
            break
          }
        }
        let above: [number, number, number] | null = null
        let aboveD = 0
        for (let s = 1; s <= maxUp + 6; s++) {
          const tx = Math.round(gx + upX * s)
          const ty = Math.round(gy + upY * s)
          const tlx = tx - x0
          const tly = ty - y0
          if (tlx >= 0 && tly >= 0 && tlx < bw && tly < bh && soft[tly * bw + tlx] > 0.5) continue
          if (isSkinLike(origClosed, tx, ty)) {
            const o = (ty * W + tx) * 4
            above = [origClosed[o], origClosed[o + 1], origClosed[o + 2]]
            aboveD = s
            break
          }
        }
        let fill: [number, number, number] = skin
        if (below && above) {
          const t = belowD / (belowD + aboveD)
          fill = [
            below[0] * (1 - t) + above[0] * t,
            below[1] * (1 - t) + above[1] * t,
            below[2] * (1 - t) + above[2] * t,
          ]
        } else if (below) {
          fill = below
        } else if (above) {
          fill = above
        }
        const o = (gy * W + gx) * 4
        closed.data[o] = Math.round(closed.data[o] * (1 - k) + fill[0] * k)
        closed.data[o + 1] = Math.round(closed.data[o + 1] * (1 - k) + fill[1] * k)
        closed.data[o + 2] = Math.round(closed.data[o + 2] * (1 - k) + fill[2] * k)
        cleanedTotal++
      }
    }
  }
  return cleanedTotal
}
