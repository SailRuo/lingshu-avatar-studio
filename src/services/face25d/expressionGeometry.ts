import type { Ellipse, FaceRig } from './types'

export type ExpressionKind = 'smile' | 'shy' | 'surprise' | 'sad' | 'angry'

export const EXPRESSION_KINDS: ExpressionKind[] = ['smile', 'shy', 'surprise', 'sad', 'angry']

export const EXPRESSION_LABELS: Record<ExpressionKind, string> = {
  smile: '微笑',
  shy: '害羞',
  surprise: '惊讶',
  sad: '难过',
  angry: '生气',
}

/**
 * Where each expression is allowed to change the picture.
 *
 * The same shapes drive the procedural drawing (blush placement), the masks
 * sent with an image edit, and the mask that keeps the rest of the character
 * untouched, so the three can never drift apart.
 */
export interface ExpressionAreas {
  /** Mouth and a little chin, the whole area a smile may redraw. */
  mouth: Ellipse
  /** One blush patch under each eye. */
  cheeks: Ellipse[]
  /** One patch per brow, wide enough for it to move and tilt. */
  brows: Ellipse[]
}

/** Cheek centres as the procedural blush places them, before any widening. */
export function cheekSpots(rig: FaceRig): Ellipse[] {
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
    const rx = 0.55 * (b.x1 - b.x0)
    return {
      cx: centers[i] + out * 0.1 * gap,
      cy: b.y1 + 0.17 * gap,
      rx,
      ry: rx * 0.45,
    }
  })
}

export function expressionAreas(rig: FaceRig): ExpressionAreas {
  const s = rig.body.faceScale
  const { left, right, range } = rig.mouth
  const corner = Math.hypot(right.x - left.x, right.y - left.y)
  const mouth: Ellipse = {
    cx: (left.x + right.x) / 2,
    // A smile also moves the lower lip and the chin, so the area sits a little low.
    cy: (left.y + right.y) / 2 + 0.05 * s,
    rx: Math.max(0.23 * s, 0.8 * corner),
    ry: Math.max(0.15 * s, 1.2 * range.h[1]),
  }
  const cheeks = cheekSpots(rig).map((spot) => ({
    ...spot,
    // The generated blush may sit a little wider and softer than the drawn one.
    rx: spot.rx * 1.5,
    ry: spot.ry * 1.8,
  }))
  const brows = rig.brows.map((brow) => ({
    ...brow,
    // A brow that tilts or lifts leaves its old place, so the patch covers both.
    rx: brow.rx * 1.35,
    ry: brow.ry * 2.4,
  }))
  return { mouth, cheeks, brows }
}

/** Everything an expression may repaint. */
export function expressionTargets(kind: ExpressionKind, areas: ExpressionAreas): Ellipse[] {
  return [...expressionMouthAreas(kind, areas), ...expressionSideAreas(kind, areas)]
}

/** The mouth part, which the runtime replaces while the character is talking. */
export function expressionMouthAreas(kind: ExpressionKind, areas: ExpressionAreas): Ellipse[] {
  return kind === 'shy' ? [] : [areas.mouth]
}

/** Brows and cheeks, which stay put whatever the mouth is doing. */
export function expressionSideAreas(kind: ExpressionKind, areas: ExpressionAreas): Ellipse[] {
  if (kind === 'smile') return []
  return kind === 'shy' ? areas.cheeks : areas.brows
}

export function ellipseBox(e: Ellipse): { x: number; y: number; w: number; h: number } {
  return { x: e.cx - e.rx, y: e.cy - e.ry, w: 2 * e.rx, h: 2 * e.ry }
}

export function insideEllipse(e: Ellipse, x: number, y: number): boolean {
  return Math.hypot((x - e.cx) / Math.max(1e-6, e.rx), (y - e.cy) / Math.max(1e-6, e.ry)) <= 1
}

function paintEllipses(
  ctx: CanvasRenderingContext2D,
  ellipses: Ellipse[],
  offsetX = 0,
  offsetY = 0,
  scaleX = 1,
  scaleY = scaleX,
): void {
  ctx.beginPath()
  for (const e of ellipses) {
    ctx.ellipse(
      (e.cx - offsetX) * scaleX,
      (e.cy - offsetY) * scaleY,
      Math.max(1, e.rx * scaleX),
      Math.max(1, e.ry * scaleY),
      0,
      0,
      Math.PI * 2,
    )
  }
  ctx.fill()
}

/** White shapes on transparent, used both as an edit mask and as a keep mask. */
export function areaMask(
  width: number,
  height: number,
  ellipses: Ellipse[],
  feather = 2,
  offsetX = 0,
  offsetY = 0,
  scaleX = 1,
  scaleY = scaleX,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  if (feather > 0) ctx.filter = `blur(${feather}px)`
  ctx.fillStyle = '#ffffff'
  paintEllipses(ctx, ellipses, offsetX, offsetY, scaleX, scaleY)
  return canvas
}

/** The picture with everything outside the areas made transparent. */
export function maskToAreas(
  source: HTMLCanvasElement,
  ellipses: Ellipse[],
  feather = 2,
): HTMLCanvasElement {
  const out = document.createElement('canvas')
  out.width = source.width
  out.height = source.height
  const ctx = out.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D')
  ctx.drawImage(source, 0, 0)
  if (!ellipses.length) return out
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(areaMask(source.width, source.height, ellipses, feather), 0, 0)
  ctx.globalCompositeOperation = 'source-over'
  return out
}
