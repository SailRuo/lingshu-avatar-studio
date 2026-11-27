import { mixRgb, type Rgb } from '../pixels'
import type { FaceRig, MouthSpec, Pixels } from '../types'

export type ExpressionId = 'neutral' | 'smile' | 'shy'

export interface ExpressionWeights {
  smile: number
  shy: number
}

/** Seconds for a weight to cover about two thirds of the way to its target. */
const EASE = 0.08

/** Eases the expression weights, so switching never jumps, even mid-sentence. */
export class ExpressionState {
  readonly current: ExpressionWeights = { smile: 0, shy: 0 }
  private target: ExpressionWeights = { smile: 0, shy: 0 }

  set(id: ExpressionId, weight = 1): void {
    const w = Math.min(1, Math.max(0, weight))
    this.target = { smile: id === 'smile' ? w : 0, shy: id === 'shy' ? w : 0 }
  }

  step(dt: number): ExpressionWeights {
    const k = 1 - Math.exp(-Math.max(0, dt) / EASE)
    for (const key of ['smile', 'shy'] as const) {
      const next = this.current[key] + (this.target[key] - this.current[key]) * k
      this.current[key] = Math.abs(next - this.target[key]) < 0.002 ? this.target[key] : next
    }
    return this.current
  }
}

/** How far the upper lids come down, as a share of the eye height. */
export function lidDrop(w: ExpressionWeights): number {
  return 0.12 * w.smile + 0.1 * w.shy
}

/** How far the mouth corners rise when smiling fully, in pixels. */
export function cornerLift(mouth: MouthSpec): number {
  return 0.16 * Math.hypot(mouth.right.x - mouth.left.x, mouth.right.y - mouth.left.y)
}

/** The closed mouth as a line whose ends turn up with `smile` (0..1). */
export function drawSmileLine(g: CanvasRenderingContext2D, mouth: MouthSpec, smile: number): void {
  const { left, right, range, colors } = mouth
  const width = Math.hypot(right.x - left.x, right.y - left.y)
  const lift = cornerLift(mouth) * smile
  g.save()
  g.translate((left.x + right.x) / 2, (left.y + right.y) / 2)
  g.rotate(Math.atan2(right.y - left.y, right.x - left.x))
  g.beginPath()
  g.moveTo(-width / 2, -lift * 0.6)
  g.quadraticCurveTo(0, lift * 1.4, width / 2, -lift * 0.6)
  g.strokeStyle = colors.line
  g.lineCap = 'round'
  g.lineWidth = Math.max(1.2, range.h[1] / 14)
  g.stroke()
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
  if (rig.eyes.length < 2) return []
  const boxes = rig.eyes.map((eye) => {
    const xs = eye.opening.map((p) => p.x)
    const ys = eye.opening.map((p) => p.y)
    return { x0: Math.min(...xs), x1: Math.max(...xs), y1: Math.max(...ys) }
  })
  const centers = boxes.map((b) => (b.x0 + b.x1) / 2)
  const gap = Math.abs(centers[1] - centers[0])
  const mid = (centers[0] + centers[1]) / 2
  return boxes.map((b, i) => {
    const out = Math.sign(centers[i] - mid) || 1
    const x = centers[i] + out * 0.1 * gap
    const y = b.y1 + 0.17 * gap
    const rx = 0.55 * (b.x1 - b.x0)
    return { x, y, rx, ry: rx * 0.45, color: mixRgb(skinNear(pixels, x, y, rx * 0.4), BLUSH_PINK, 0.65) }
  })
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
