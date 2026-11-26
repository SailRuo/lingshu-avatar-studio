import type { FaceShapes } from '../rig'
import type { EyeShape, Point } from '../types'

/** The four clicks for one eye, in the order the user is asked for them. */
export interface EyeClicks {
  outer: Point
  inner: Point
  top: Point
  bottom: Point
}

export const EYE_CLICK_ORDER: Array<keyof EyeClicks> = ['outer', 'inner', 'top', 'bottom']

/** Points on the quadratic from a to b that passes through `via` halfway. */
function arc(a: Point, via: Point, b: Point, count: number): Point[] {
  const c = { x: 2 * via.x - (a.x + b.x) / 2, y: 2 * via.y - (a.y + b.y) / 2 }
  const out: Point[] = []
  for (let i = 0; i < count; i++) {
    const t = i / count
    const u = 1 - t
    out.push({ x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y })
  }
  return out
}

/**
 * An eye opening from the two corners, the top of the upper lid and the bottom
 * of the lower one. The iris starts as the tall ellipse anime eyes usually
 * have, resting on the lower lid; the user drags it onto the real one.
 */
export function eyeFromClicks(clicks: EyeClicks): EyeShape {
  const { outer, inner, top, bottom } = clicks
  const [a, b] = outer.x < inner.x ? [outer, inner] : [inner, outer]
  const upper = arc(a, top, b, 13)
  const lower = arc(b, bottom, a, 13)
  const width = Math.hypot(b.x - a.x, b.y - a.y)
  const height = Math.max(1, bottom.y - top.y)
  const rx = Math.min(width * 0.38, height * 0.45)
  const ry = Math.min(rx * 1.2, height * 0.55)
  return {
    opening: [...upper, ...lower],
    iris: { cx: (top.x + bottom.x) / 2, cy: bottom.y - ry * 1.04, rx, ry },
  }
}

export function shapesFromClicks(left: EyeClicks, right: EyeClicks, mouth: [Point, Point]): FaceShapes {
  const eyes: [EyeShape, EyeShape] = [eyeFromClicks(left), eyeFromClicks(right)]
  if (eyes[0].iris.cx > eyes[1].iris.cx) eyes.reverse()
  const [m0, m1] = mouth[0].x <= mouth[1].x ? mouth : [mouth[1], mouth[0]]
  return { eyes, mouth: { left: m0, right: m1 } }
}
