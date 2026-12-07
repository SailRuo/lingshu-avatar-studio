import { z } from 'zod'
import type { Ellipse, EyeShape, FaceRig, MouthColors, Pixels, Point } from './types'

/** Where the face is, before anything is derived from it. */
export interface FaceShapes {
  /** Left and right as seen in the picture. */
  eyes: [EyeShape, EyeShape]
  brows?: [Ellipse, Ellipse]
  mouth: { left: Point; right: Point }
}

export const DEFAULT_MOUTH_COLORS: MouthColors = {
  line: 'rgb(105, 66, 66)',
  deep: 'rgb(92, 30, 42)',
  inner: 'rgb(150, 56, 68)',
  tongue: 'rgb(232, 126, 136)',
  teeth: 'rgb(255, 252, 250)',
}

const point = z.object({ x: z.number(), y: z.number() })
const ellipse = z.object({ cx: z.number(), cy: z.number(), rx: z.number().positive(), ry: z.number().positive() })
const pair = z.tuple([z.number(), z.number()])

export const faceRigSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  eyes: z.array(z.object({ opening: z.array(point).min(3), iris: ellipse })).min(1),
  brows: z.array(ellipse),
  eyeReach: z.object({ x: z.number().nonnegative(), y: z.number().nonnegative() }),
  mouth: z.object({
    left: point,
    right: point,
    range: z.object({ w: pair, h: pair, lift: pair }),
    shut: z.number().min(0).max(1),
    colors: z.object({
      line: z.string(),
      deep: z.string(),
      inner: z.string(),
      tongue: z.string(),
      teeth: z.string(),
    }),
  }),
  body: z.object({
    centerX: z.number(),
    neckY: z.number(),
    bottomY: z.number(),
    faceScale: z.number().positive(),
  }),
  hairWeights: z.array(z.number().min(0).max(1)).optional(),
  sclera: z.string().optional(),
})

export function parseFaceRig(value: unknown): FaceRig {
  return faceRigSchema.parse(value) as FaceRig
}

function bounds(points: Point[]) {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  return { x0, y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 }
}

/**
 * The closed mouth line's colour: per column between the corners the darkest
 * pixel, then the darkest twentieth. Drawn smiles fade towards the middle and
 * sag below the corner line, so the search is tall and the median too light.
 */
export function sampleMouthLine(image: Pixels, mouth: { left: Point; right: Point }): string | undefined {
  const { left, right } = mouth
  const found: number[][] = []
  for (let x = Math.ceil(left.x); x <= Math.floor(right.x); x++) {
    const t = (x - left.x) / Math.max(1, right.x - left.x)
    const cy = Math.round(left.y + (right.y - left.y) * t)
    let best: number[] | null = null
    for (let y = cy - 6; y <= cy + 6; y++) {
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue
      const o = (y * image.width + x) * 4
      const px = [image.data[o], image.data[o + 1], image.data[o + 2]]
      if (!best || px[0] + px[1] + px[2] < best[0] + best[1] + best[2]) best = px
    }
    if (best) found.push(best)
  }
  if (found.length < 3) return undefined
  found.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))
  const [r, g, b] = found[Math.floor(found.length / 20)]
  return `rgb(${r}, ${g}, ${b})`
}

/** Brows sit a sixth of the eye spacing above the top of the opening. */
export function defaultBrows(eyes: [EyeShape, EyeShape]): [Ellipse, Ellipse] {
  const spacing = eyeSpacing(eyes)
  return eyes.map((eye) => {
    const b = bounds(eye.opening)
    // Anime brows often sit on the bangs, well above the lid — not in the
    // empty forehead strip just over the lashes (that region has no ink).
    return {
      cx: b.x0 + b.w / 2,
      cy: b.y0 - 0.32 * spacing,
      rx: 0.26 * spacing,
      ry: 0.09 * spacing,
    }
  }) as [Ellipse, Ellipse]
}

export function eyeSpacing(eyes: [EyeShape, EyeShape]): number {
  return Math.max(1, Math.hypot(eyes[1].iris.cx - eyes[0].iris.cx, eyes[1].iris.cy - eyes[0].iris.cy))
}

/**
 * Turns the located face into everything the runtime needs. The proportions
 * were read off the hand-tuned watermelon character; fed its own eyes and
 * mouth, it gives back its tuned eye reach, mouth size and neck line.
 */
export function deriveRig(
  shapes: FaceShapes,
  width: number,
  height: number,
  colors: Partial<MouthColors> = {},
): FaceRig {
  const { eyes, mouth } = shapes
  const spacing = eyeSpacing(eyes)
  const faceScale = 1.6 * spacing

  const reach = eyes.map((eye) => {
    const b = bounds(eye.opening)
    const x = Math.min(Math.max((b.w - 2 * eye.iris.rx) / 2, 0.08 * b.w), 0.2 * b.w)
    return { x, y: Math.min(0.75 * x, 0.25 * b.h) }
  })
  const eyeReach = {
    x: Math.min(reach[0].x, reach[1].x),
    y: Math.min(reach[0].y, reach[1].y),
  }

  const halfCorners = Math.hypot(mouth.right.x - mouth.left.x, mouth.right.y - mouth.left.y) / 2
  const mouthMid = { x: (mouth.left.x + mouth.right.x) / 2, y: (mouth.left.y + mouth.right.y) / 2 }
  const eyeMidX = (eyes[0].iris.cx + eyes[1].iris.cx) / 2

  return {
    width,
    height,
    eyes: [...eyes],
    brows: [...(shapes.brows ?? defaultBrows(eyes))],
    eyeReach,
    mouth: {
      left: mouth.left,
      right: mouth.right,
      range: {
        w: [0.43 * halfCorners, Math.max(0.125 * spacing, 0.9 * halfCorners)],
        h: [0.028 * spacing, 0.188 * spacing],
        lift: [0.007 * spacing, 0.021 * spacing],
      },
      shut: 0.06,
      colors: { ...DEFAULT_MOUTH_COLORS, ...colors },
    },
    body: {
      centerX: (eyeMidX + mouthMid.x) / 2,
      neckY: Math.min(height, mouthMid.y + 0.21 * faceScale),
      bottomY: height,
      faceScale,
    },
  }
}
