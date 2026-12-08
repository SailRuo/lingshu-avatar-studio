import { cheekSpots, EXPRESSION_KINDS, type ExpressionKind } from '../expressionGeometry'
import { clamp } from '../math'
import { mixRgb, parseRgb, type Rgb } from '../pixels'
import type { FaceRig, MouthSpec, Pixels } from '../types'
import type { MouthStyle } from './mouth'

export type ExpressionId = 'neutral' | ExpressionKind

export type ExpressionWeights = Record<ExpressionKind, number>

/** Seconds for a weight to cover about two thirds of the way to its target. */
const EASE = 0.08

function noWeights(): ExpressionWeights {
  return { smile: 0, shy: 0, surprise: 0, sad: 0, angry: 0 }
}

/** Eases the expression weights, so switching never jumps, even mid-sentence. */
export class ExpressionState {
  readonly current: ExpressionWeights = noWeights()
  private target: ExpressionWeights = noWeights()

  set(id: ExpressionId, weight = 1): void {
    const next = noWeights()
    if (id !== 'neutral') next[id] = Math.min(1, Math.max(0, weight))
    this.target = next
  }

  step(dt: number): ExpressionWeights {
    const k = 1 - Math.exp(-Math.max(0, dt) / EASE)
    for (const key of EXPRESSION_KINDS) {
      const next = this.current[key] + (this.target[key] - this.current[key]) * k
      this.current[key] = Math.abs(next - this.target[key]) < 0.002 ? this.target[key] : next
    }
    return this.current
  }
}

/** How far the upper lids come down, as a share of the eye height. */
export function lidDrop(w: ExpressionWeights): number {
  return 0.12 * w.smile + 0.1 * w.shy + 0.16 * w.sad + 0.12 * w.angry
}

/** How far the mouth corners rise when smiling fully, in pixels. */
export function cornerLift(mouth: MouthSpec): number {
  return 0.16 * Math.hypot(mouth.right.x - mouth.left.x, mouth.right.y - mouth.left.y)
}

/** The closed mouth as a line whose ends turn up with `smile` (0..1). */
export function drawSmileLine(
  g: CanvasRenderingContext2D,
  mouth: MouthSpec,
  smile: number,
  style?: MouthStyle,
): void {
  const { left, right, range, colors } = mouth
  const width = Math.hypot(right.x - left.x, right.y - left.y)
  const lift = cornerLift(mouth) * smile
  const baseW = Math.max(1.2, range.h[1] / 14)
  const lineRgb = parseRgb(colors.line) ?? [105, 66, 66]
  g.save()
  g.translate((left.x + right.x) / 2, (left.y + right.y) / 2)
  g.rotate(Math.atan2(right.y - left.y, right.x - left.x))

  // Keep painted lower lip visible when smiling on full-lipped characters.
  if (style?.lowerLipPatch && style.lipPresence > 0.14) {
    const patch = style.lowerLipPatch
    const slices = 16
    const sliceW = patch.width / slices
    const span = width * 1.12
    const destW = span / slices
    g.globalAlpha = clamp((style.lipPresence - 0.14) / 0.35, 0, 1)
    for (let i = 0; i < slices; i++) {
      const t = (i + 0.5) / slices
      const mt = 1 - t
      const y = mt * mt * -lift * 0.6 + 2 * mt * t * (lift * 1.4) + t * t * -lift * 0.6
      g.drawImage(
        patch,
        i * sliceW,
        0,
        sliceW + 0.5,
        patch.height,
        (t - 0.5) * span - destW * 0.5,
        y - 1,
        destW * 1.05,
        patch.height,
      )
    }
    g.globalAlpha = 1
  }

  // Tapered closed smile line: crisp across the middle, tapering softly at the corners.
  const steps = 16
  g.lineCap = 'round'
  for (let i = 0; i < steps; i++) {
    const t0 = i / steps
    const t1 = (i + 1) / steps
    const pt = (t: number) => {
      const mt = 1 - t
      return {
        x: (t - 0.5) * width,
        y: mt * mt * -lift * 0.6 + 2 * mt * t * (lift * 1.4) + t * t * -lift * 0.6,
      }
    }
    const a = pt(t0)
    const b = pt(t1)
    const mid = Math.sin(((t0 + t1) * 0.5) * Math.PI)
    g.beginPath()
    g.moveTo(a.x, a.y)
    g.lineTo(b.x, b.y)
    g.strokeStyle = rgba(lineRgb, 0.5 + 0.45 * mid)
    g.lineWidth = baseW * (0.45 + 0.65 * mid)
    g.stroke()
  }
  g.restore()
}

export interface BlushSpot {
  x: number
  y: number
  rx: number
  ry: number
  color: Rgb
}

const BLUSH_PINK: Rgb = [255, 105, 125]

/** One cheek patch under each eye, tinted from the skin it sits on. */
export function blushSpots(rig: FaceRig, pixels: Pixels): BlushSpot[] {
  return cheekSpots(rig).map((spot) => ({
    x: spot.cx,
    y: spot.cy,
    rx: spot.rx,
    ry: spot.ry,
    color: mixRgb(skinNear(pixels, spot.cx, spot.cy, spot.rx * 0.4), BLUSH_PINK, 0.65),
  }))
}

function skinNear(pixels: Pixels, cx: number, cy: number, r: number): Rgb {
  const sum = [0, 0, 0]
  let n = 0
  for (let y = Math.round(cy - r); y <= cy + r; y++) {
    for (let x = Math.round(cx - r); x <= cx + r; x++) {
      if (x < 0 || y < 0 || x >= pixels.width || y >= pixels.height) continue
      const o = (y * pixels.width + x) * 4
      if (pixels.data[o + 3] < 200) continue
      for (let c = 0; c < 3; c++) sum[c] += pixels.data[o + c]
      n++
    }
  }
  return n ? [sum[0] / n, sum[1] / n, sum[2] / n] : [250, 225, 215]
}

function rgba([r, g, b]: Rgb, a: number): string {
  return `rgba(${r}, ${g}, ${b}, ${a})`
}

/** Soft cheek patches, multiplied in so the skin's own shading shows through. */
export function drawBlush(g: CanvasRenderingContext2D, spots: BlushSpot[], shy: number): void {
  if (shy <= 0) return
  g.save()
  g.globalCompositeOperation = 'multiply'
  for (const s of spots) {
    g.save()
    g.translate(s.x, s.y)
    g.scale(1, s.ry / s.rx)
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, s.rx)
    const a = 0.5 * shy
    grad.addColorStop(0, rgba(s.color, a))
    grad.addColorStop(0.55, rgba(s.color, a * 0.6))
    grad.addColorStop(1, rgba(s.color, 0))
    g.fillStyle = grad
    g.beginPath()
    g.arc(0, 0, s.rx, 0, Math.PI * 2)
    g.fill()
    g.restore()
  }
  g.restore()
}
