import { clamp, coverage, insidePolygon, smooth } from '../math'
import type { Ellipse, EyeShape, Pixels } from '../types'

/**
 * One eye cut by shape, not by color: the eye white with the iris painted out,
 * the iris as an ellipse that slides as a whole, and the opening outline.
 * The iris only shows inside the opening, so the lashes and lids, which lie
 * outside it, cover the iris as it moves.
 */
export interface EyeLayers {
  x0: number
  y0: number
  w: number
  h: number
  /** Opening coverage per pixel, 0..1. */
  open: Float32Array
  /** Eye white with the iris removed, RGB. */
  white: Float32Array
  /** Iris, premultiplied RGBA. */
  irisPx: Float32Array
  /** Original eye-region RGB, used to slide the real upper lash/lid down smoothly. */
  origRgb: Uint8ClampedArray
  /** Fractional top and bottom row of the opening per column (-1 when empty). */
  lidTop: Float32Array
  lidBottom: Float32Array
}

function irisDistance(iris: Ellipse, x: number, y: number): number {
  return Math.hypot((x - iris.cx) / iris.rx, (y - iris.cy) / iris.ry)
}

export function eyeBox(shape: EyeShape, reach: { x: number; y: number }) {
  const { iris, opening } = shape
  const pad = Math.ceil(Math.max(reach.x, reach.y)) + 2
  const xs = opening.map((p) => p.x).concat(iris.cx - iris.rx, iris.cx + iris.rx)
  const ys = opening.map((p) => p.y).concat(iris.cy - iris.ry, iris.cy + iris.ry)
  const x0 = Math.floor(Math.min(...xs)) - pad
  const y0 = Math.floor(Math.min(...ys)) - pad
  return {
    x0,
    y0,
    w: Math.ceil(Math.max(...xs)) + pad - x0,
    h: Math.ceil(Math.max(...ys)) + pad - y0,
  }
}

export function buildEyeLayers(
  src: Pixels,
  shape: EyeShape,
  reach: { x: number; y: number },
  chosen?: [number, number, number],
): EyeLayers {
  const { iris, opening } = shape
  const { x0, y0, w, h } = eyeBox(shape, reach)
  const orig = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    const sy = y0 + y
    if (sy < 0 || sy >= src.height) continue
    for (let x = 0; x < w; x++) {
      const sx = x0 + x
      if (sx < 0 || sx >= src.width) continue
      const from = (sy * src.width + sx) * 4
      orig.set(src.data.subarray(from, from + 4), (y * w + x) * 4)
    }
  }

  const open = new Float32Array(w * h)
  const irisA = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      open[y * w + x] = coverage((px, py) => insidePolygon(opening, px, py), x0 + x, y0 + y)
    }
  }
  const dist = (x: number, y: number) => irisDistance(iris, x0 + x + 0.5, y0 + y + 0.5)
  // The dark rim of the iris sits a little outside the ellipse. It has to travel with the iris,
  // and the eye white has to start past it, or a ring stays behind when the iris moves.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) irisA[y * w + x] = 1 - smooth(1.02, 1.1, dist(x, y))
  }

  // The drawn eye white is the least coloured of the light pixels in the ring
  // outside the pupil. Skin is lighter and more common, so a plain median of
  // the ring goes pink. Thresholds are ranks in this ring, not fixed colours.
  const ring: number[][] = []
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = dist(x, y)
      if (d < 1 || d > 1.4) continue
      const o = (y * w + x) * 4
      ring.push([orig[o], orig[o + 1], orig[o + 2]])
    }
  }
  const lumaOf = (rgb: number[]) => rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114
  const satOf = (rgb: number[]) => {
    const max = Math.max(rgb[0], rgb[1], rgb[2])
    return max ? (max - Math.min(rgb[0], rgb[1], rgb[2])) / max : 0
  }
  const byLuma = [...ring].sort((a, b) => lumaOf(a) - lumaOf(b))
  const light = byLuma.slice(byLuma.length >> 1)
  light.sort((a, b) => satOf(a) - satOf(b))
  const neutral = light.slice(0, Math.max(6, Math.ceil(light.length * 0.08)))
  neutral.sort((a, b) => lumaOf(a) - lumaOf(b))
  const fill = chosen ?? (neutral.length ? neutral[neutral.length >> 1] : [236, 236, 236])
  const white = new Float32Array(w * h * 3)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x
      const t = smooth(1.04, 1.22, dist(x, y))
      for (let ch = 0; ch < 3; ch++) white[k * 3 + ch] = fill[ch] * (1 - t) + orig[k * 4 + ch] * t
    }
  }

  // Iris: the original pixels inside the opening. Where the lids hide it,
  // carry a visible pixel of the same column out to the ellipse. It is taken a few rows in,
  // because the rows touching the lash are darkened by it.
  const irisPx = new Float32Array(w * h * 4)
  for (let x = 0; x < w; x++) {
    let top = -1
    let bot = -1
    for (let y = 0; y < h; y++) {
      if (open[y * w + x] >= 1 && irisA[y * w + x] >= 1) {
        if (top < 0) top = y
        bot = y
      }
    }
    for (let y = 0; y < h; y++) {
      const k = y * w + x
      if (!irisA[k]) continue
      let sy = y
      if (top < 0) sy = -1
      else if (y < top) sy = Math.min(top + 3, bot)
      else if (y > bot) sy = Math.max(bot - 3, top)
      const from = sy < 0 ? k : sy * w + x
      const a = irisA[k]
      for (let ch = 0; ch < 3; ch++) irisPx[k * 4 + ch] = orig[from * 4 + ch] * a
      irisPx[k * 4 + 3] = a
    }
  }

  const rawTop = new Float32Array(w).fill(-1)
  const rawBottom = new Float32Array(w).fill(-1)
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const cur = open[y * w + x]
      if (cur >= 0.5 && rawTop[x] < 0) {
        const prev = y > 0 ? open[(y - 1) * w + x] : 0
        rawTop[x] = y - (cur - 0.5) / Math.max(0.05, cur - prev)
      }
      if (cur >= 0.5) {
        const next = y + 1 < h ? open[(y + 1) * w + x] : 0
        rawBottom[x] = y + (cur - 0.5) / Math.max(0.05, cur - next)
      }
    }
  }
  const smoothEdge = (arr: Float32Array) => {
    const out = new Float32Array(arr)
    for (let x = 0; x < w; x++) {
      if (arr[x] < 0) continue
      let sum = arr[x] * 2
      let weight = 2
      if (x > 0 && arr[x - 1] >= 0) {
        sum += arr[x - 1]
        weight += 1
      }
      if (x + 1 < w && arr[x + 1] >= 0) {
        sum += arr[x + 1]
        weight += 1
      }
      out[x] = sum / weight
    }
    return out
  }

  const origRgb = new Uint8ClampedArray(w * h * 3)
  for (let i = 0; i < w * h; i++) {
    origRgb[i * 3] = orig[i * 4]
    origRgb[i * 3 + 1] = orig[i * 4 + 1]
    origRgb[i * 3 + 2] = orig[i * 4 + 2]
  }

  return {
    x0,
    y0,
    w,
    h,
    open,
    white,
    irisPx,
    origRgb,
    lidTop: smoothEdge(rawTop),
    lidBottom: smoothEdge(rawBottom),
  }
}

/**
 * Paints the eye with the iris moved by (dx, dy) into `region`, which covers exactly the eye box.
 * `drop` (0..1) slides the character's own upper lash and eyelid skin smoothly downward
 * over the eye opening with sub-pixel antialiasing.
 */
export function placeEye(region: Pixels, eye: EyeLayers, dx: number, dy: number, drop = 0): void {
  const data = region.data
  const { w, h, open, white, irisPx, origRgb, lidTop, lidBottom } = eye
  const fetch = (x: number, y: number, ch: number) =>
    x < 0 || y < 0 || x >= w || y >= h ? 0 : irisPx[(y * w + x) * 4 + ch]
  const fetchOrig = (x: number, sy: number, ch: number) => {
    const ya = clamp(Math.floor(sy), 0, h - 1)
    const yb = Math.min(h - 1, ya + 1)
    const fy = clamp(sy - ya, 0, 1)
    return origRgb[(ya * w + x) * 3 + ch] * (1 - fy) + origRgb[(yb * w + x) * 3 + ch] * fy
  }
  const iris = [0, 0, 0, 0]
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x
      const o = open[k]
      if (!o) continue
      const sx = x - dx
      const sy = y - dy
      const xa = Math.floor(sx)
      const ya = Math.floor(sy)
      const fx = sx - xa
      const fy = sy - ya
      for (let ch = 0; ch < 4; ch++) {
        const top = fetch(xa, ya, ch) * (1 - fx) + fetch(xa + 1, ya, ch) * fx
        const bot = fetch(xa, ya + 1, ch) * (1 - fx) + fetch(xa + 1, ya + 1, ch) * fx
        iris[ch] = top * (1 - fy) + bot * fy
      }
      let c0 = white[k * 3] * (1 - iris[3]) + iris[0]
      let c1 = white[k * 3 + 1] * (1 - iris[3]) + iris[1]
      let c2 = white[k * 3 + 2] * (1 - iris[3]) + iris[2]
      if (drop > 0 && lidTop[x] >= 0) {
        const shift = drop * (lidBottom[x] - lidTop[x])
        const front = lidTop[x] + shift
        // Smooth 1.8px edge at the lowered upper-lash rim; pull real lash/lid pixels down.
        const lid = smooth(front + 0.9, front - 0.9, y)
        if (lid > 0.001) {
          const srcY = y - shift
          c0 = c0 * (1 - lid) + fetchOrig(x, srcY, 0) * lid
          c1 = c1 * (1 - lid) + fetchOrig(x, srcY, 1) * lid
          c2 = c2 * (1 - lid) + fetchOrig(x, srcY, 2) * lid
        }
      }
      data[k * 4] = data[k * 4] * (1 - o) + c0 * o
      data[k * 4 + 1] = data[k * 4 + 1] * (1 - o) + c1 * o
      data[k * 4 + 2] = data[k * 4 + 2] * (1 - o) + c2 * o
    }
  }
}
