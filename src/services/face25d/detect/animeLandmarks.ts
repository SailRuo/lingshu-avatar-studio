import type { FaceShapes } from '../rig'
import type { Ellipse, EyeShape, Point } from '../types'
import { browFrom, smoothRing } from './mediapipe'

/** A landmark in image pixels with the heatmap peak as its score. */
export interface ScoredPoint extends Point {
  score: number
}

export interface FaceBox {
  x0: number
  y0: number
  x1: number
  y1: number
  score: number
}

/**
 * The 28 points of hysts/anime-face-detector, numbered as in its README:
 * 0-4 jaw, 5-10 brows, 11-16 and 17-22 the eyes (upper lid first, clockwise
 * in the picture), 23 nose, 24-27 mouth with 24 and 26 the corners.
 */
const LEFT_EYE = [11, 12, 13, 16, 15, 14]
const RIGHT_EYE = [17, 18, 19, 22, 21, 20]
const LEFT_BROW = [5, 6, 7]
const RIGHT_BROW = [8, 9, 10]
const MOUTH_LEFT = 24
const MOUTH_RIGHT = 26
/** Below this the point is a guess; the nose is often not drawn, so it is left out. */
const POINT_SCORE = 0.3
export const FACE_SCORE = 0.28

/** The best box in a YOLOv8 output laid out as [cx, cy, w, h, score] by `count` anchors. */
export function bestFace(output: Float32Array, count: number, scale: number): FaceBox | null {
  let best = -1
  for (let i = 0; i < count; i++) if (best < 0 || output[4 * count + i] > output[4 * count + best]) best = i
  if (best < 0) return null
  const cx = output[best]
  const cy = output[count + best]
  const w = output[2 * count + best]
  const h = output[3 * count + best]
  return {
    x0: (cx - w / 2) / scale,
    y0: (cy - h / 2) / scale,
    x1: (cx + w / 2) / scale,
    y1: (cy + h / 2) / scale,
    score: output[4 * count + best],
  }
}

/** Square crop around the face the landmark model was trained on: the longer side padded by a quarter. */
export function landmarkCrop(box: FaceBox, inputSize: number): { cx: number; cy: number; scale: number } {
  const size = Math.max(box.x1 - box.x0, box.y1 - box.y0) * 1.25
  return { cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, scale: inputSize / size }
}

/**
 * Peak of each heatmap, nudged a quarter cell toward the higher neighbour,
 * mapped back through the crop. `stride` is input pixels per heatmap cell.
 * Flip averaging and DARK decoding move the points by about a pixel, so they
 * are left out.
 */
export function decodeHeatmaps(
  heatmaps: Float32Array,
  count: number,
  side: number,
  stride: number,
  crop: { cx: number; cy: number; scale: number },
  inputSize: number,
): ScoredPoint[] {
  const out: ScoredPoint[] = []
  const cells = side * side
  for (let k = 0; k < count; k++) {
    const m = heatmaps.subarray(k * cells, (k + 1) * cells)
    let at = 0
    for (let i = 1; i < cells; i++) if (m[i] > m[at]) at = i
    const px = at % side
    const py = Math.floor(at / side)
    let dx = 0
    let dy = 0
    if (px > 0 && px < side - 1) dx = 0.25 * Math.sign(m[at + 1] - m[at - 1])
    if (py > 0 && py < side - 1) dy = 0.25 * Math.sign(m[at + side] - m[at - side])
    // Cell i maps to input pixel i * stride, as in mmpose's transform_preds.
    const ix = (px + dx) * stride
    const iy = (py + dy) * stride
    out.push({
      x: crop.cx + (ix - inputSize / 2) / crop.scale,
      y: crop.cy + (iy - inputSize / 2) / crop.scale,
      score: m[at],
    })
  }
  return out
}

/** The opening through the six lid points, and a first iris resting on the lower lid for fitIris to correct. */
function eyeFrom(points: Point[]): EyeShape {
  const opening = smoothRing(points, 3)
  const xs = opening.map((p) => p.x)
  const ys = opening.map((p) => p.y)
  const top = Math.min(...ys)
  const bottom = Math.max(...ys)
  const width = Math.max(...xs) - Math.min(...xs)
  const height = Math.max(1, bottom - top)
  const rx = Math.min(width * 0.38, height * 0.45)
  const ry = Math.min(rx * 1.2, height * 0.55)
  return {
    opening,
    iris: { cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: bottom - ry * 1.04, rx, ry },
  }
}

export interface AnimeShapes extends FaceShapes {
  /** 0..1; below 0.6 the points are shown for checking rather than trusted. */
  confidence: number
  /**
   * Lid-to-lid height over the eye spacing is past what real eyes reach
   * (about 0.18 on a photo, 0.25-0.42 on drawings), so this is a drawing even
   * when the photo landmarker also finds a face in it.
   */
  drawnEyes: boolean
}

const DRAWN_EYE_HEIGHT = 0.22

export function shapesFromAnimeLandmarks(points: ScoredPoint[], faceScore: number): AnimeShapes {
  const pick = (indices: number[]) => indices.map((i) => points[i])
  const eyes: [EyeShape, EyeShape] = [eyeFrom(pick(LEFT_EYE)), eyeFrom(pick(RIGHT_EYE))]
  if (eyes[0].iris.cx > eyes[1].iris.cx) eyes.reverse()
  const brows: [Ellipse, Ellipse] = [browFrom(points, LEFT_BROW), browFrom(points, RIGHT_BROW)]
  if (brows[0].cx > brows[1].cx) brows.reverse()
  let left: Point = points[MOUTH_LEFT]
  let right: Point = points[MOUTH_RIGHT]
  if (left.x > right.x) [left, right] = [right, left]
  const used = [...LEFT_EYE, ...RIGHT_EYE, MOUTH_LEFT, MOUTH_RIGHT]
  const sure = faceScore >= FACE_SCORE && used.every((i) => points[i].score >= POINT_SCORE)
  const below = left.y > eyes[0].iris.cy && right.y > eyes[1].iris.cy
  const height = (indices: number[]) => {
    const ys = indices.map((i) => points[i].y)
    return Math.max(...ys) - Math.min(...ys)
  }
  const center = (indices: number[]) => ({
    x: indices.reduce((s, i) => s + points[i].x, 0) / indices.length,
    y: indices.reduce((s, i) => s + points[i].y, 0) / indices.length,
  })
  const a = center(LEFT_EYE)
  const b = center(RIGHT_EYE)
  const gap = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
  return {
    eyes,
    brows,
    mouth: { left: { x: left.x, y: left.y }, right: { x: right.x, y: right.y } },
    confidence: sure && below ? 0.9 : 0.4,
    drawnEyes: (height(LEFT_EYE) + height(RIGHT_EYE)) / 2 / gap >= DRAWN_EYE_HEIGHT,
  }
}
