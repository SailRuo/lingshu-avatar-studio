import { describe, expect, it } from 'vitest'
import {
  bestFace,
  decodeHeatmaps,
  landmarkCrop,
  shapesFromAnimeLandmarks,
  type ScoredPoint,
} from '../../src/services/face25d/detect/animeLandmarks'

/** The reference detector's 28 points on the watermelon picture (1024 px). */
const MELON: Array<[number, number]> = [
  [444.8, 460.3], [491.5, 519.9], [587.7, 546.9], [684.5, 505.8], [716.6, 431.8],
  [467.5, 372.6], [495.1, 353.8], [526.2, 347.7], [620.9, 338.5], [651.7, 337.8], [681.6, 349.7],
  [465.7, 444.4], [492.5, 410.2], [536.4, 418.0], [492.8, 473.1], [514.5, 471.8], [533.1, 465.9],
  [623.7, 409.0], [665.5, 392.7], [696.5, 421.6], [633.7, 456.0], [653.0, 459.7], [675.3, 457.4],
  [587.0, 447.2], [568.6, 501.2], [587.0, 502.4], [604.5, 497.3], [586.5, 503.0],
]
const points = (score = 0.9): ScoredPoint[] => MELON.map(([x, y]) => ({ x, y, score }))

function box(pts: Array<{ x: number; y: number }>) {
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
}

describe('anime landmark model output', () => {
  it('takes the highest-scoring YOLO box and undoes the letterbox scale', () => {
    const count = 3
    const out = new Float32Array(5 * count)
    out.set([100, 320, 50], 0)
    out.set([100, 300, 50], count)
    out.set([20, 200, 10], 2 * count)
    out.set([20, 160, 10], 3 * count)
    out.set([0.1, 0.85, 0.3], 4 * count)
    const face = bestFace(out, count, 0.5)!
    expect(face.score).toBeCloseTo(0.85)
    expect(face.x0).toBeCloseTo(440)
    expect(face.y0).toBeCloseTo(440)
    expect(face.x1).toBeCloseTo(840)
    expect(face.y1).toBeCloseTo(760)
  })

  it('maps a heatmap peak back to image pixels through the crop', () => {
    const crop = landmarkCrop({ x0: 400, y0: 300, x1: 720, y1: 620, score: 1 }, 256)
    const side = 64
    const maps = new Float32Array(2 * side * side)
    maps[32 * side + 32] = 1
    maps[side * side + 10 * side + 50] = 0.8
    maps[side * side + 10 * side + 51] = 0.5
    const [a, b] = decodeHeatmaps(maps, 2, side, 4, crop, 256)
    expect(a.x).toBeCloseTo(560)
    expect(a.y).toBeCloseTo(460)
    expect(a.score).toBeCloseTo(1)
    // 400 px of face span 256 input px, so one input px is 1.5625 image px.
    expect(b.x).toBeCloseTo(560 + (50.25 * 4 - 128) * 1.5625)
    expect(b.y).toBeCloseTo(460 + (10 * 4 - 128) * 1.5625)
  })
})

describe('shapes from anime landmarks', () => {
  it('outlines both eyes and puts the corners on the mouth of the watermelon girl', () => {
    const shapes = shapesFromAnimeLandmarks(points(), 0.85)
    expect(shapes.confidence).toBeGreaterThanOrEqual(0.6)
    const [left, right] = shapes.eyes.map((e) => box(e.opening))
    // Hand-measured openings: x 469-541, y 406-475 and x 622-690, y 393-461.
    expect(Math.abs(left.x0 - 469)).toBeLessThan(8)
    expect(Math.abs(left.x1 - 541)).toBeLessThan(8)
    expect(Math.abs(left.y0 - 406)).toBeLessThan(8)
    expect(Math.abs(left.y1 - 475)).toBeLessThan(8)
    expect(Math.abs(right.x0 - 622)).toBeLessThan(8)
    expect(Math.abs(right.x1 - 690)).toBeLessThan(10)
    expect(Math.abs(right.y0 - 393)).toBeLessThan(8)
    expect(Math.abs(right.y1 - 461)).toBeLessThan(8)
    for (const eye of shapes.eyes) {
      const b = box(eye.opening)
      expect(eye.iris.cx).toBeGreaterThan(b.x0)
      expect(eye.iris.cx).toBeLessThan(b.x1)
    }
    expect(Math.hypot(shapes.mouth.left.x - 567, shapes.mouth.left.y - 501)).toBeLessThan(4)
    expect(Math.hypot(shapes.mouth.right.x - 604, shapes.mouth.right.y - 497)).toBeLessThan(4)
    expect(shapes.brows![0].cx).toBeLessThan(shapes.brows![1].cx)
  })

  it('tells drawn eyes from real ones by lid height over eye spacing', () => {
    expect(shapesFromAnimeLandmarks(points(), 0.85).drawnEyes).toBe(true)
    // The same face with the lids squeezed to a real eye's height.
    const flat = points().map((p, i) => {
      if (i < 11 || i > 22) return p
      const cy = i <= 16 ? 445 : 430
      return { ...p, y: cy + (p.y - cy) * 0.4 }
    })
    expect(shapesFromAnimeLandmarks(flat, 0.85).drawnEyes).toBe(false)
  })

  it('asks for a check when the eye or mouth points are weak', () => {
    const weak = points()
    weak[15].score = 0.1
    expect(shapesFromAnimeLandmarks(weak, 0.85).confidence).toBeLessThan(0.6)
    expect(shapesFromAnimeLandmarks(points(), 0.1).confidence).toBeLessThan(0.6)
    const noNose = points()
    noNose[23].score = 0.05
    expect(shapesFromAnimeLandmarks(noNose, 0.85).confidence).toBeGreaterThanOrEqual(0.6)
  })
})
