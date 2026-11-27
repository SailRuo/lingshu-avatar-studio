import {
  LEFT_BROW_INDICES,
  LEFT_EYE_RING_INDICES,
  RIGHT_BROW_INDICES,
  RIGHT_EYE_RING_INDICES,
} from '../../cv/landmarker'
import type { FaceShapes } from '../rig'
import type { Ellipse, EyeShape, Point } from '../types'

/** Iris centre and four edge points, as MediaPipe numbers them for each eye ring above. */
const IRIS = [
  { center: 468, edge: [469, 470, 471, 472] },
  { center: 473, edge: [474, 475, 476, 477] },
]
const MOUTH_LEFT = 61
const MOUTH_RIGHT = 291

function centroid(points: Point[]): Point {
  const n = Math.max(1, points.length)
  return {
    x: points.reduce((s, p) => s + p.x, 0) / n,
    y: points.reduce((s, p) => s + p.y, 0) / n,
  }
}

/** Closed Catmull-Rom through the ring, `steps` points per segment. */
export function smoothRing(ring: Point[], steps = 2): Point[] {
  const out: Point[] = []
  const n = ring.length
  for (let i = 0; i < n; i++) {
    const p0 = ring[(i - 1 + n) % n]
    const p1 = ring[i]
    const p2 = ring[(i + 1) % n]
    const p3 = ring[(i + 2) % n]
    for (let s = 0; s < steps; s++) {
      const t = s / steps
      const t2 = t * t
      const t3 = t2 * t
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) })
    }
  }
  return out
}

/** Pulls every point `by` pixels toward the centre; a tight opening never shows lid skin. */
export function shrinkRing(ring: Point[], by: number): Point[] {
  const c = centroid(ring)
  return ring.map((p) => {
    const d = Math.hypot(p.x - c.x, p.y - c.y)
    if (d <= by) return { ...p }
    const k = (d - by) / d
    return { x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k }
  })
}

function eyeFrom(landmarks: Point[], ringIndices: number[]): EyeShape {
  const ring = ringIndices.map((i) => landmarks[i])
  const middle = centroid(ring)
  // Match the iris by distance, so a mirrored model output cannot swap the eyes.
  const iris = IRIS.map(({ center, edge }) => ({ center: landmarks[center], edge: edge.map((i) => landmarks[i]) }))
    .filter((it) => it.center)
    .sort(
      (a, b) =>
        Math.hypot(a.center.x - middle.x, a.center.y - middle.y) -
        Math.hypot(b.center.x - middle.x, b.center.y - middle.y),
    )[0]
  let ellipse: Ellipse
  if (iris) {
    const rx = Math.max(...iris.edge.map((p) => Math.abs(p.x - iris.center.x)), 1)
    ellipse = { cx: iris.center.x, cy: iris.center.y, rx, ry: rx }
  } else {
    const w = Math.max(...ring.map((p) => p.x)) - Math.min(...ring.map((p) => p.x))
    ellipse = { cx: middle.x, cy: middle.y, rx: w * 0.22, ry: w * 0.22 }
  }
  return { opening: shrinkRing(smoothRing(ring), 0.6), iris: ellipse }
}

export function browFrom(landmarks: Point[], indices: number[]): Ellipse {
  const pts = indices.map((i) => landmarks[i])
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  const rx = (Math.max(...xs) - Math.min(...xs)) / 2
  return {
    cx: (Math.max(...xs) + Math.min(...xs)) / 2,
    cy: (Math.max(...ys) + Math.min(...ys)) / 2,
    rx: Math.max(1, rx),
    ry: Math.max(1, rx * 0.32),
  }
}

export interface DetectedShapes extends FaceShapes {
  /** 0..1; below 0.6 the user should check the points before going on. */
  confidence: number
}

/** Face mesh landmarks (image pixels) to the shapes the runtime cuts the eyes and mouth from. */
export function shapesFromLandmarks(landmarks: Point[]): DetectedShapes {
  const eyes: [EyeShape, EyeShape] = [
    eyeFrom(landmarks, LEFT_EYE_RING_INDICES),
    eyeFrom(landmarks, RIGHT_EYE_RING_INDICES),
  ]
  if (eyes[0].iris.cx > eyes[1].iris.cx) eyes.reverse()
  const brows: [Ellipse, Ellipse] = [browFrom(landmarks, LEFT_BROW_INDICES), browFrom(landmarks, RIGHT_BROW_INDICES)]
  if (brows[0].cx > brows[1].cx) brows.reverse()
  let left = landmarks[MOUTH_LEFT]
  let right = landmarks[MOUTH_RIGHT]
  if (left.x > right.x) [left, right] = [right, left]

  const eyeWidth = (eye: EyeShape) =>
    Math.max(...eye.opening.map((p) => p.x)) - Math.min(...eye.opening.map((p) => p.x))
  const width = (eyeWidth(eyes[0]) + eyeWidth(eyes[1])) / 2
  const level = Math.abs(eyes[0].iris.cy - eyes[1].iris.cy) < width * 0.3
  const below = left.y > eyes[0].iris.cy && right.y > eyes[1].iris.cy
  const irisSane = eyes.every((eye) => eye.iris.rx > eyeWidth(eye) * 0.15)
  return {
    eyes,
    brows,
    mouth: { left, right },
    confidence: level && below && irisSane ? 0.9 : 0.4,
  }
}

export async function detectFaceShapes(source: HTMLCanvasElement): Promise<DetectedShapes | null> {
  const { detectFaceLandmarks } = await import('../../cv/landmarker')
  const result = await detectFaceLandmarks(source)
  if (!result || result.landmarks.length < 478) return null
  return shapesFromLandmarks(result.landmarks)
}
