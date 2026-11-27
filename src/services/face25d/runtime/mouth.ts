import { clamp } from '../math'
import type { MouthSpec, Pixels } from '../types'

/**
 * Wipes the closed mouth line with the skin just below it, column by column,
 * so an open mouth can be painted in its place.
 */
export function wipeMouth(image: Pixels, mouth: MouthSpec): void {
  const { left, right } = mouth
  const x0 = Math.max(0, Math.floor(left.x - 6))
  const y0 = Math.max(0, Math.floor(Math.min(left.y, right.y) - 8))
  const x1 = Math.min(image.width, x0 + Math.ceil(right.x - left.x) + 12)
  const y1 = Math.min(image.height, y0 + 22)
  const d = image.data
  const stride = image.width
  for (let x = x0; x < x1; x++) {
    const s = ((y1 - 1) * stride + x) * 4
    const skin = (d[s] + d[s + 1] + d[s + 2]) / 3
    for (let y = y0; y < y1 - 1; y++) {
      const o = (y * stride + x) * 4
      const lum = (d[o] + d[o + 1] + d[o + 2]) / 3
      const k = clamp((skin - lum - 1) / 6, 0, 1)
      for (let c = 0; c < 3; c++) d[o + c] = d[o + c] * (1 - k) + d[s + c] * k
    }
  }
}

/**
 * The open mouth, as wide and as deep as `open` (0..1), drawn between the two corners.
 * `smile` (0..1) raises the corners `cornerLift` pixels, flattens the upper lip and rounds the lower.
 */
export function drawMouth(
  g: CanvasRenderingContext2D,
  mouth: MouthSpec,
  open: number,
  smile = 0,
  cornerLift = 0,
): void {
  const { left, right, range, colors } = mouth
  const mix = ([a, b]: [number, number]) => a + (b - a) * open
  const w = Math.min(mix(range.w), Math.hypot(right.x - left.x, right.y - left.y) / 2 + 2)
  const h = mix(range.h)
  const lift = mix(range.lift)
  const up = cornerLift * smile
  const round = 0.78 + 0.14 * smile
  g.save()
  g.translate((left.x + right.x) / 2, (left.y + right.y) / 2)
  g.rotate(Math.atan2(right.y - left.y, right.x - left.x))
  const path = new Path2D()
  path.moveTo(-w, -up)
  path.quadraticCurveTo(0, -lift * 2 * (1 - 0.5 * smile), w, -up)
  path.bezierCurveTo(w * round, h * 1.33, -w * round, h * 1.33, -w, -up)
  path.closePath()
  const fill = g.createLinearGradient(0, -lift, 0, h)
  fill.addColorStop(0, colors.deep)
  fill.addColorStop(1, colors.inner)
  g.fillStyle = fill
  g.fill(path)
  g.save()
  g.clip(path)
  if (h > range.h[1] / 3) {
    g.fillStyle = colors.tongue
    g.beginPath()
    g.ellipse(0, h * 0.88, w * 0.62, h * 0.32, 0, 0, Math.PI * 2)
    g.fill()
    g.fillStyle = colors.teeth
    g.fillRect(-w, -lift - up - 2, w * 2, (h + lift) * 0.16 + 2)
  }
  g.restore()
  g.strokeStyle = colors.line
  g.lineJoin = 'round'
  g.lineWidth = Math.max(1, range.h[1] / 19)
  g.stroke(path)
  g.restore()
}
