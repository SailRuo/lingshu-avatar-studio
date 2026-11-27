import type { Pixels } from './types'

export type Rgb = [number, number, number]

export function pixelsOf(canvas: HTMLCanvasElement): Pixels {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  return { width: canvas.width, height: canvas.height, data }
}

/** The pixel at (x, y), rounded and clamped to the picture, with its alpha. */
export function rgbaAt(img: Pixels, x: number, y: number): [number, number, number, number] {
  const px = Math.min(img.width - 1, Math.max(0, Math.round(x)))
  const py = Math.min(img.height - 1, Math.max(0, Math.round(y)))
  const o = (py * img.width + px) * 4
  return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]]
}

/** Bilinear luma, for edge searches between pixel centres. */
export function lumaAt(img: Pixels, x: number, y: number): number {
  const x0 = Math.min(img.width - 2, Math.max(0, Math.floor(x)))
  const y0 = Math.min(img.height - 2, Math.max(0, Math.floor(y)))
  const fx = Math.min(1, Math.max(0, x - x0))
  const fy = Math.min(1, Math.max(0, y - y0))
  const l = (xx: number, yy: number) => {
    const o = (yy * img.width + xx) * 4
    return luma(img.data[o], img.data[o + 1], img.data[o + 2])
  }
  const top = l(x0, y0) * (1 - fx) + l(x0 + 1, y0) * fx
  const bottom = l(x0, y0 + 1) * (1 - fx) + l(x0 + 1, y0 + 1) * fx
  return top * (1 - fy) + bottom * fy
}

export function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

export function saturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b)
  return max ? (max - Math.min(r, g, b)) / max : 0
}

/** Per-channel median of a list of colours. */
export function medianRgb(list: Rgb[]): Rgb | null {
  if (!list.length) return null
  const mid = list.length >> 1
  return [0, 1, 2].map((c) => list.map((p) => p[c]).sort((a, b) => a - b)[mid]) as Rgb
}

/** Hue in degrees, saturation and lightness 0..1. */
export function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const R = r / 255
  const G = g / 255
  const B = b / 255
  const max = Math.max(R, G, B)
  const min = Math.min(R, G, B)
  const l = (max + min) / 2
  const d = max - min
  if (!d) return [0, 0, l]
  const s = d / (1 - Math.abs(2 * l - 1))
  let h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4
  h *= 60
  if (h < 0) h += 360
  return [h, s, l]
}

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const hp = (((h % 360) + 360) % 360) / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  const [r, g, b] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x]
  const m = l - c / 2
  return [r, g, b].map((v) => Math.round((v + m) * 255)) as Rgb
}

/** `from` turned `t` of the way towards `to` along the shorter way round the colour wheel. */
export function mixHue(from: number, to: number, t: number): number {
  const d = ((to - from + 540) % 360) - 180
  return (from + d * t + 360) % 360
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [0, 1, 2].map((c) => Math.round(a[c] + (b[c] - a[c]) * t)) as Rgb
}

export function rgbCss([r, g, b]: Rgb): string {
  return `rgb(${r}, ${g}, ${b})`
}

export function parseRgb(css: string): Rgb | null {
  const m = css.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/)
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])]
  const hex = css.match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const v = parseInt(hex[1], 16)
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
  }
  return null
}

/** CIE Lab (D65), for clustering colours the way they look. */
export function rgbToLab([r, g, b]: Rgb): Rgb {
  const lin = (v: number) => {
    const c = v / 255
    return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92
  }
  const R = lin(r)
  const G = lin(g)
  const B = lin(b)
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047)
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B)
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
