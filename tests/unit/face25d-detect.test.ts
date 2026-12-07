import { describe, expect, it } from 'vitest'
import { openTrack, sampleTrack } from '../../src/services/audio/openTrack'
import {
  checkClosedEyes,
  cleanRemnantLashes,
  closedEyeStamp,
  editPolygon,
  fillOpenings,
} from '../../src/services/face25d/closedEyesCore'
import { eyeFromClicks, shapesFromClicks } from '../../src/services/face25d/detect/clicks'
import { shapesFromLandmarks } from '../../src/services/face25d/detect/mediapipe'
import type { Pixels, Point } from '../../src/services/face25d/types'
import {
  LEFT_EYE_RING_INDICES,
  RIGHT_EYE_RING_INDICES,
} from '../../src/services/cv/landmarker'

function ringAround(cx: number, cy: number, rx: number, ry: number, count: number): Point[] {
  return Array.from({ length: count }, (_, i) => {
    const a = (i / count) * Math.PI * 2
    return { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry }
  })
}

function fakeLandmarks(): Point[] {
  const pts: Point[] = Array.from({ length: 478 }, () => ({ x: 500, y: 500 }))
  ringAround(400, 400, 30, 12, 16).forEach((p, i) => (pts[LEFT_EYE_RING_INDICES[i]] = p))
  ringAround(600, 402, 30, 12, 16).forEach((p, i) => (pts[RIGHT_EYE_RING_INDICES[i]] = p))
  pts[468] = { x: 402, y: 400 }
  ;[469, 470, 471, 472].forEach((k, i) => (pts[k] = ringAround(402, 400, 11, 11, 4)[i]))
  pts[473] = { x: 598, y: 402 }
  ;[474, 475, 476, 477].forEach((k, i) => (pts[k] = ringAround(598, 402, 11, 11, 4)[i]))
  pts[61] = { x: 455, y: 560 }
  pts[291] = { x: 545, y: 560 }
  return pts
}

describe('face25d detection', () => {
  it('maps face mesh landmarks to eyes ordered left to right', () => {
    const shapes = shapesFromLandmarks(fakeLandmarks())
    expect(shapes.eyes[0].iris.cx).toBe(402)
    expect(shapes.eyes[1].iris.cx).toBe(598)
    expect(shapes.eyes[0].iris.rx).toBeCloseTo(11, 0)
    expect(shapes.eyes[0].opening.length).toBe(32)
    const xs = shapes.eyes[0].opening.map((p) => p.x)
    expect(Math.max(...xs)).toBeLessThan(430)
    expect(shapes.mouth.left.x).toBe(455)
    expect(shapes.confidence).toBeGreaterThan(0.6)
  })

  it('builds an eye opening through the four clicks', () => {
    const eye = eyeFromClicks({
      outer: { x: 470, y: 440 },
      inner: { x: 540, y: 440 },
      top: { x: 505, y: 406 },
      bottom: { x: 505, y: 474 },
    })
    const ys = eye.opening.map((p) => p.y)
    expect(Math.min(...ys)).toBeCloseTo(406, 0)
    expect(Math.max(...ys)).toBeCloseTo(474, 0)
    expect(eye.iris.cy + eye.iris.ry).toBeLessThanOrEqual(474)
    const shapes = shapesFromClicks(
      { outer: { x: 700, y: 440 }, inner: { x: 630, y: 440 }, top: { x: 665, y: 410 }, bottom: { x: 665, y: 470 } },
      { outer: { x: 470, y: 440 }, inner: { x: 540, y: 440 }, top: { x: 505, y: 406 }, bottom: { x: 505, y: 474 } },
      [{ x: 600, y: 500 }, { x: 560, y: 500 }],
    )
    expect(shapes.eyes[0].iris.cx).toBeLessThan(shapes.eyes[1].iris.cx)
    expect(shapes.mouth.left.x).toBe(560)
  })
})

function eyePicture(): { image: Pixels; eye: ReturnType<typeof eyeFromClicks> } {
  const width = 120
  const height = 100
  const data = new Uint8ClampedArray(width * height * 4)
  const eye = eyeFromClicks({
    outer: { x: 30, y: 50 },
    inner: { x: 90, y: 50 },
    top: { x: 60, y: 30 },
    bottom: { x: 60, y: 70 },
  })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inIris = Math.hypot((x - eye.iris.cx) / eye.iris.rx, (y - eye.iris.cy) / eye.iris.ry) < 1
      data.set(inIris ? [40, 60, 180, 255] : [235, 200, 185, 255], (y * width + x) * 4)
    }
  }
  return { image: { width, height, data }, eye }
}

describe('face25d closed eyes', () => {
  it('rejects an unchanged picture and accepts filled openings', () => {
    const { image, eye } = eyePicture()
    expect(checkClosedEyes(image, image, [eye]).ok).toBe(false)
    const closed = { ...image, data: new Uint8ClampedArray(image.data) }
    const lashes = fillOpenings(closed, [eye])
    expect(lashes).toHaveLength(1)
    const result = checkClosedEyes(image, closed, [eye])
    expect(result.ok).toBe(true)
    expect(result.irisLeft).toBeLessThan(0.05)
  })

  it('expands editPolygon and closedEyeStamp enough to cover upper lashes on narrow eyes without touching the brow', () => {
    const narrowEye = eyeFromClicks({
      outer: { x: 20, y: 60 },
      inner: { x: 80, y: 58 },
      top: { x: 50, y: 49 },
      bottom: { x: 50, y: 71 },
    })
    const brow = { cx: 50, cy: 24, rx: 32, ry: 5 }
    const poly = editPolygon(narrowEye, brow)
    const stamp = closedEyeStamp(narrowEye, brow)
    expect(stamp).toEqual(poly)
    const minY = Math.min(...poly.map((p) => p.y))
    const minX = Math.min(...poly.map((p) => p.x))
    const maxX = Math.max(...poly.map((p) => p.x))
    // Covers at least 18px above the top of the opening (well beyond the old 0.35 * 22 = 7.7px)
    expect(49 - minY).toBeGreaterThan(18)
    // Stays below the eyebrow centre
    expect(minY).toBeGreaterThan(brow.cy)
    // Covers winged corners outside the eye opening
    expect(20 - minX).toBeGreaterThan(14)
    expect(maxX - 80).toBeGreaterThan(14)
  })

  it('erases tall upper lashes in procedural fillOpenings', () => {
    const { image, eye } = eyePicture()
    // Paint a thick dark upper lash band 8px above the opening top (y = 22..29)
    for (let y = 22; y <= 29; y++) {
      for (let x = 40; x <= 80; x++) {
        image.data.set([28, 22, 24, 255], (y * image.width + x) * 4)
      }
    }
    fillOpenings(image, [eye])
    const mid = (24 * image.width + 60) * 4
    expect(image.data[mid]).toBeGreaterThan(190)
  })

  it('cleans clipped open-eye upper lash remnants while keeping bangs and the closed lid lash line', () => {
    const width = 140
    const height = 120
    const skin: [number, number, number, number] = [235, 200, 185, 255]
    const lash: [number, number, number, number] = [30, 22, 24, 255]
    const hair: [number, number, number, number] = [70, 50, 45, 255]
    const openData = new Uint8ClampedArray(width * height * 4)
    const closedData = new Uint8ClampedArray(width * height * 4)
    const eye = eyeFromClicks({
      outer: { x: 40, y: 64 },
      inner: { x: 100, y: 64 },
      top: { x: 70, y: 52 },
      bottom: { x: 70, y: 76 },
    })
    for (let i = 0; i < width * height; i++) {
      openData.set(skin, i * 4)
      closedData.set(skin, i * 4)
    }
    // Open eye: dark upper lash arch from y = 41..55 across x = 48..92
    for (let y = 41; y <= 55; y++) {
      for (let x = 48; x <= 92; x++) {
        openData.set(lash, (y * width + x) * 4)
      }
    }
    // Simulated legacy closed-eye paste: wiped y >= 47 to skin, leaving clipped lash top at y = 41..46
    for (let y = 41; y <= 46; y++) {
      for (let x = 48; x <= 92; x++) {
        closedData.set(lash, (y * width + x) * 4)
      }
    }
    // New closed-eye lash curve inside the lower opening (y = 66..68)
    for (let y = 66; y <= 68; y++) {
      for (let x = 46; x <= 94; x++) {
        closedData.set(lash, (y * width + x) * 4)
      }
    }
    // Crossing bang strand from the top of the frame down to y = 50 on the left edge (x = 42..45)
    for (let y = 0; y <= 50; y++) {
      for (let x = 42; x <= 45; x++) {
        openData.set(hair, (y * width + x) * 4)
        closedData.set(hair, (y * width + x) * 4)
      }
    }

    const cleaned = cleanRemnantLashes(
      { width, height, data: openData },
      { width, height, data: closedData },
      [eye],
    )
    expect(cleaned).toBeGreaterThan(100)
    // Clipped upper lash remnant was replaced with skin
    const remnantO = (43 * width + 70) * 4
    expect(closedData[remnantO]).toBeGreaterThan(210)
    // Closed-eye lower lash line is untouched
    const closedLashO = (67 * width + 70) * 4
    expect(closedData[closedLashO]).toBeLessThan(50)
    // Bang strand reaching the top of the frame is preserved
    const bangO = (43 * width + 43) * 4
    expect(closedData[bangO]).toBeLessThan(100)
  })
})

describe('openTrack', () => {
  it('opens on a tone and leads it by 30 ms', () => {
    const rate = 16000
    const samples = new Float32Array(rate)
    for (let i = rate * 0.4; i < rate * 0.7; i++) samples[i] = Math.sin((2 * Math.PI * 400 * i) / rate) * 0.5
    const track = openTrack(samples, rate)
    expect(sampleTrack(track, 0.2)).toBeLessThan(0.05)
    expect(sampleTrack(track, 0.5)).toBeGreaterThan(0.3)
    expect(sampleTrack(track, 0.385)).toBeGreaterThan(sampleTrack(track, 0.36))
    expect(sampleTrack(track, 0.9)).toBeLessThan(0.05)
  })
})
