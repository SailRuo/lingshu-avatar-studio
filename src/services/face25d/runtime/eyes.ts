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
  /** Per column: top and bottom row of the opening (-1 when empty), and the upper lash colour, RGB. */
  lidTop: Int16Array
  lidBottom: Int16Array
  lash: Float32Array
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

export function buildEyeLayers(src: Pixels, shape: EyeShape, reach: { x: number; y: number }): EyeLayers {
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

  // Eye white: per row, the median of the white that shows beside the iris,
  // so the shadow under the upper lash carries across where the iris was.
  const rows: Array<number[] | null> = new Array(h).fill(null)
  for (let y = 0; y < h; y++) {
    const seen: number[][] = []
    for (let x = 0; x < w; x++) {
      const k = y * w + x
      if (open[k] < 1 || dist(x, y) < 1.2) continue
      seen.push([orig[k * 4], orig[k * 4 + 1], orig[k * 4 + 2]])
    }
    if (seen.length < 3) continue
    seen.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))
    rows[y] = seen[seen.length >> 1]
  }
  for (let y = 0; y < h; y++) {
    if (rows[y]) continue
    for (let r = 1; r < h; r++) {
      if (rows[y - r]) {
        rows[y] = rows[y - r]
        break
      }
      if (rows[y + r]) {
        rows[y] = rows[y + r]
        break
      }
    }
  }
  const fallback = [255, 255, 255]
  const white = new Float32Array(w * h * 3)
  for (let y = 0; y < h; y++) {
    const a = rows[Math.max(0, y - 1)] ?? fallback
    const b = rows[y] ?? fallback
    const c = rows[Math.min(h - 1, y + 1)] ?? fallback
    for (let x = 0; x < w; x++) {
      const k = y * w + x
      const t = smooth(1.12, 1.32, dist(x, y))
      for (let ch = 0; ch < 3; ch++) {
        const row = (a[ch] + b[ch] * 2 + c[ch]) / 4
        white[k * 3 + ch] = row * (1 - t) + orig[k * 4 + ch] * t
      }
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
  const lidTop = new Int16Array(w).fill(-1)
  const lidBottom = new Int16Array(w).fill(-1)
  const lash = new Float32Array(w * 3)
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (open[y * w + x] < 0.5) continue
      if (lidTop[x] < 0) lidTop[x] = y
      lidBottom[x] = y
    }
    if (lidTop[x] < 0) continue
    let best = Infinity
    for (let y = Math.max(0, lidTop[x] - 4); y <= lidTop[x]; y++) {
      const k = (y * w + x) * 4
      const sum = orig[k] + orig[k + 1] + orig[k + 2]
      if (sum >= best) continue
      best = sum
      for (let ch = 0; ch < 3; ch++) lash[x * 3 + ch] = orig[k + ch]
    }
  }
  return { x0, y0, w, h, open, white, irisPx, lidTop, lidBottom, lash }
}

/**
 * Paints the eye with the iris moved by (dx, dy) into `region`, which covers exactly the eye box.
 * `drop` (0..1) brings the upper lid down that share of the eye height, in the lash colour.
 */
export function placeEye(region: Pixels, eye: EyeLayers, dx: number, dy: number, drop = 0): void {
  const data = region.data
  const { w, h, open, white, irisPx, lidTop, lidBottom, lash } = eye
  const fetch = (x: number, y: number, ch: number) =>
    x < 0 || y < 0 || x >= w || y >= h ? 0 : irisPx[(y * w + x) * 4 + ch]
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
      const lid = drop > 0 && lidTop[x] >= 0 ? clamp(lidTop[x] + drop * (lidBottom[x] - lidTop[x]) - y, 0, 1) : 0
      for (let ch = 0; ch < 3; ch++) {
        let eyePx = white[k * 3 + ch] * (1 - iris[3]) + iris[ch]
        eyePx = eyePx * (1 - lid) + lash[x * 3 + ch] * lid
        data[k * 4 + ch] = data[k * 4 + ch] * (1 - o) + eyePx * o
      }
    }
  }
}
