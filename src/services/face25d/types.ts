import type { Point } from '../../types/character'

export type { Point }

export interface Ellipse {
  cx: number
  cy: number
  rx: number
  ry: number
}

/** One eye as two shapes: the lid opening and the iris that slides behind it. */
export interface EyeShape {
  opening: Point[]
  iris: Ellipse
}

export interface MouthColors {
  line: string
  deep: string
  inner: string
  tongue: string
  teeth: string
}

export interface MouthSpec {
  left: Point
  right: Point
  /** Half width, depth below the corner line, and upper lip lift, at openness 0 and 1. */
  range: { w: [number, number]; h: [number, number]; lift: [number, number] }
  /** Below this openness the closed mouth from the picture is shown. */
  shut: number
  colors: MouthColors
}

/** Anchors the body mesh is laid out from, in image pixels. */
export interface BodySpec {
  centerX: number
  neckY: number
  bottomY: number
  /** Head radius; every motion amplitude scales with it. */
  faceScale: number
}

export interface FaceRig {
  width: number
  height: number
  eyes: EyeShape[]
  brows: Ellipse[]
  /** How far the iris can travel, in pixels. */
  eyeReach: { x: number; y: number }
  mouth: MouthSpec
  body: BodySpec
  /** Sway weight per body mesh vertex, row by row; no sway when absent. */
  hairWeights?: number[]
  /** Eye white chosen by the user, `rgb(r, g, b)`. Absent means estimated from the picture. */
  sclera?: string
}

/** Same layout as ImageData, so the compositing code runs without a DOM. */
export interface Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
}
