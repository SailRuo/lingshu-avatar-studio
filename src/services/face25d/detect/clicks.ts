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

/**
 * From corner a, round through the extreme point `via`, to corner b: two
 * quarter ellipses meeting at `via` with a level tangent there. Anime eyes are
 * rounded like this; a narrow real eye still comes out almond-shaped.
 */
function arc(a: Point, via: Point, b: Point, count: number): Point[] {
  const out: Point[] = []
  const half = count / 2
  for (let i = 0; i < count; i++) {
    const [from, k] = i < half ? [a, i / half] : [b, 2 - i / half]
    const t = (k * Math.PI) / 2
    out.push({ x: via.x + (from.x - via.x) * Math.cos(t), y: from.y + (via.y - from.y) * Math.sin(t) })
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
  const upper = arc(a, top, b, 14)
  const lower = arc(b, bottom, a, 14)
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
