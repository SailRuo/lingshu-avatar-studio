import type { Point } from './types'

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function smooth(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

export function insidePolygon(pts: Point[], x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]
    const b = pts[j]
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** Fraction of the pixel at (x, y) covered by a shape, from a 4x4 grid of samples. */
export function coverage(test: (x: number, y: number) => boolean, x: number, y: number): number {
  let n = 0
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) if (test(x + (i + 0.5) / 4, y + (j + 0.5) / 4)) n++
  return n / 16
}

/** Deterministic generator, so a pose replays the same way from the same seed. */
export function makeRandom(seed = 12345): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

function noise(t: number, s: number): number {
  const h = (n: number) => {
    const x = Math.sin(n * 127.1 + s * 311.7) * 43758.5453
    return x - Math.floor(x)
  }
  const i = Math.floor(t)
  const f = t - i
  const u = f * f * (3 - 2 * f)
  return (h(i) * (1 - u) + h(i + 1) * u) * 2 - 1
}

export function fbm(t: number, s: number): number {
  return noise(t, s) * 0.7 + noise(t * 2.3, s + 17) * 0.3
}

export interface Spring {
  x: number
  v: number
}

export function spring(s: Spring, target: number, k: number, z: number, dt: number): void {
  const c = 2 * Math.sqrt(k) * z
  s.v += (k * (target - s.x) - c * s.v) * dt
  s.x += s.v * dt
}
