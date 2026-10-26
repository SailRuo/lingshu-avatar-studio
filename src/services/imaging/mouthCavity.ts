/**
 * The cavity behind the lips.
 *
 * When the mouth opens, the lips have to reveal something: the inside of the
 * mouth. That is what this layer is — a fixed picture of the cavity with a row
 * of upper teeth, a tongue and a shaded palate. The lips slide over it; only
 * the mouth mesh deforms.
 *
 * The cavity is more than the dark interior, though. The head layer keeps a
 * baked copy of the closed mouth, and the lips only cover it while they are at
 * rest. As soon as the mouth opens, the gaps between the deformed lips and the
 * baked mouth would show the old lip line as a second, frozen mouth. The layer
 * therefore also carries a thin skin patch around the opening: whenever it is
 * faded in, it replaces the baked mouth with the same skin that surrounds it.
 */

import type { Point, Rect } from '../../types/character'
import type { Mask } from '../cv/masks'
import { createMask, maskToCanvas, polygonArea } from '../cv/masks'
import {
  MOUTH_APERTURE_HEIGHT,
  MOUTH_APERTURE_WIDTH,
  mouthAperture,
  mouthApertureEnvelope,
  type MouthControl,
} from '../render/mouthDeform'

export interface MouthCavityOptions {
  /** The original picture, used to sample a plausible skin colour. */
  source: HTMLCanvasElement
  /** The bounding box of the cavity texture. */
  box: Rect
  control: MouthControl
  /**
   * Paint the upper teeth into the cavity. Defaults to on: a cavity without
   * teeth reads as a black hole. Pass `false` only for a reference cut.
   */
  drawTeeth?: boolean
  /**
   * A full-canvas picture of the same character with the mouth clearly open.
   * When present the cavity is cut from those real pixels instead of being
   * painted, which is the only way to get truly photographic teeth and tongue
   * shading. A reference whose opening is too small is rejected: stretching a
   * two-pixel gap across the whole cavity reads as a mouth full of giant flat
   * teeth, which is worse than the painted version.
   */
  reference?: HTMLCanvasElement
}

/** Height of the tooth band, relative to the visible cavity window. */
const TEETH_BAND = 0.3
/**
 * Where the teeth start, relative to the top of the window.
 *
 * The window is the opening at full openness, but the lip only reaches its
 * full lift on the widest shapes. Placing the teeth at the very top would hide
 * them behind the lip for every ordinary vowel; a little lower leaves them
 * visible as soon as the lip parts, with the shadow of the lip above them.
 */
const TEETH_TOP = 0.14

/** How much of the aperture rim the surface is allowed to blur. */
const ENVELOPE_FEATHER_PX = 0.9

/**
 * Soft edge of the hole punched through the lips. A one-pixel cut makes the
 * dark interior meet the lip colour as a hard vector edge; a couple of pixels
 * lets the two blend the way a painted lip does.
 */
const APERTURE_FEATHER_PX = 0.8

/** Below this share of mouth-like pixels the reference is not open enough. */
const REFERENCE_MIN_COVERAGE = 0.28

export { MOUTH_APERTURE_HEIGHT, MOUTH_APERTURE_WIDTH }

/** Whether a point lies inside a polygon (even-odd rule). */
function pointInPolygon(point: Point, polygon: Point[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i]
    const b = polygon[j]
    if (a.y > point.y !== b.y > point.y) {
      const t = (point.y - a.y) / (b.y - a.y)
      if (point.x < a.x + t * (b.x - a.x)) inside = !inside
    }
  }
  return inside
}

/**
 * Checks that the inner lip ring can be used to open the mouth.
 *
 * The landmarker sometimes returns an inner ring that collapsed onto the
 * outer one, or that came back inside out. Cutting the opening along such a
 * ring would tear a hole into the lips, so the character falls back to the
 * plain mouth textures instead.
 */
export function isUsableInnerLip(geometry: { lipInner: Point[]; mouth: Point[] }): boolean {
  const inner = geometry.lipInner
  const outer = geometry.mouth
  if (inner.length < 6 || outer.length < 6) return false
  const outerArea = polygonArea(outer)
  if (outerArea <= 1) return false
  const innerArea = polygonArea(inner)
  if (innerArea <= 0 || innerArea >= outerArea * 0.92) return false
  let cx = 0
  let cy = 0
  for (const point of inner) {
    cx += point.x
    cy += point.y
  }
  cx /= inner.length
  cy /= inner.length
  return pointInPolygon({ x: cx, y: cy }, outer)
}

function envelopePath(points: Point[]): Path2D {
  const path = new Path2D()
  points.forEach((point, index) => {
    if (index === 0) path.moveTo(point.x, point.y)
    else path.lineTo(point.x, point.y)
  })
  path.closePath()
  return path
}

/**
 * Softens the hard crease at the mouth corners.
 *
 * The lip line converges to a dark point at each corner. Once the lips are cut
 * out and deformed, that point is dragged along with the corner and reads as a
 * dark bar floating beside the opening. Fading only the very corner lets the
 * head underneath show through while the mouth is closed (which keeps the
 * original crease) and lets the cavity's skin patch show through once it is
 * open (which makes the corner disappear instead of stretching).
 */
export function softenMouthCorners(
  layer: HTMLCanvasElement,
  control: MouthControl,
  box: Rect,
): void {
  const ctx = layer.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  const width = layer.width
  const height = layer.height
  let image: ImageData
  try {
    image = ctx.getImageData(0, 0, width, height)
  } catch {
    return
  }
  const data = image.data
  const rx = Math.max(6, (control.cornerR.x - control.cornerL.x) * 0.075)
  const ry = Math.max(4, (control.lower.y - control.upper.y) * 0.25)
  const corners = [
    { x: control.cornerL.x - box.x, y: control.cornerL.y - box.y },
    { x: control.cornerR.x - box.x, y: control.cornerR.y - box.y },
  ]
  for (const corner of corners) {
    const x0 = Math.max(0, Math.floor(corner.x - rx))
    const x1 = Math.min(width - 1, Math.ceil(corner.x + rx))
    const y0 = Math.max(0, Math.floor(corner.y - ry))
    const y1 = Math.min(height - 1, Math.ceil(corner.y + ry))
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dx = (x - corner.x) / rx
        const dy = (y - corner.y) / ry
        const distance = Math.min(1, Math.sqrt(dx * dx + dy * dy))
        if (distance >= 1) continue
        const i = (y * width + x) * 4
        if (data[i + 3] === 0) continue
        const t = distance
        const fade = 0.2 + 0.8 * (t * t * (3 - 2 * t))
        data[i + 3] = Math.round(data[i + 3] * fade)
      }
    }
  }
  ctx.putImageData(image, 0, 0)
}

/**
 * Cuts the opening out of the mouth layer.
 *
 * The mouth texture keeps the lips; the hole in the middle is where the
 * cavity shows through when the jaw drops. The hole reaches a little beyond
 * the inner lip line, so that the line between the lips is removed as a
 * whole: what is left at the edge of the hole is plain skin, and plain skin
 * that gets stretched does not look like a smear.
 */
export function punchMouthAperture(
  layer: HTMLCanvasElement,
  aperture: Mask,
  box: Rect,
): void {
  const ctx = layer.getContext('2d')
  if (!ctx) return
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  ctx.drawImage(maskToCanvas(aperture, box, APERTURE_FEATHER_PX), 0, 0)
  ctx.restore()
}

interface CavityWindow {
  cx: number
  top: number
  width: number
  height: number
}

/** The window the cavity has to fill, in cavity-texture coordinates. */
function cavityWindow(points: Point[], box: Rect): CavityWindow {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const point of points) {
    minX = Math.min(minX, point.x)
    maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, point.y)
    maxY = Math.max(maxY, point.y)
  }
  return {
    cx: (minX + maxX) / 2 - box.x,
    top: minY - box.y,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  }
}

/**
 * Replaces the baked mouth on the head layer with plain skin.
 *
 * The patch is cut from the character itself, one column at a time: the whole
 * column inside the cavity box is a vertical blend between the skin above and
 * the skin below. Replacing the entire box (rather than just the lip pixels)
 * matters: the closed mouth also leaves dark corners and smile lines outside
 * the lip mask, and any of those pixels left in the patch would be drawn over
 * the head as dark wings whenever the cavity fades in. The result keeps the
 * shading of the philtrum and the chin, so it disappears into the face.
 */
function paintSkinBackdrop(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  box: Rect,
  width: number,
  height: number,
): void {
  const patch = document.createElement('canvas')
  patch.width = width
  patch.height = height
  const patchCtx = patch.getContext('2d', { willReadFrequently: true })
  if (!patchCtx) return
  patchCtx.drawImage(source, box.x, box.y, box.w, box.h, 0, 0, width, height)
  let image: ImageData
  try {
    image = patchCtx.getImageData(0, 0, width, height)
  } catch {
    return
  }
  const data = image.data

  const sample = (x: number, y: number): [number, number, number] => {
    const yy = Math.min(height - 1, Math.max(0, Math.round(y)))
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    for (let dx = -2; dx <= 2; dx += 1) {
      const xx = Math.min(width - 1, Math.max(0, Math.round(x + dx)))
      const i = (yy * width + xx) * 4
      if (data[i + 3] < 8) continue
      r += data[i]
      g += data[i + 1]
      b += data[i + 2]
      n += 1
    }
    if (!n) return [232, 221, 210]
    return [r / n, g / n, b / n]
  }

  // Sample just inside the box border: the box is a margin around the lips,
  // so those rows are skin whatever the mouth is doing.
  const topRow = Math.max(1, Math.round(height * 0.1))
  const bottomRow = Math.min(height - 2, Math.round(height * 0.9))
  for (let x = 0; x < width; x += 1) {
    const top = sample(x, topRow)
    const bottom = sample(x, bottomRow)
    for (let y = 0; y < height; y += 1) {
      const t = y / Math.max(1, height - 1)
      const blend = t * t * (3 - 2 * t)
      const i = (y * width + x) * 4
      data[i] = top[0] + (bottom[0] - top[0]) * blend
      data[i + 1] = top[1] + (bottom[1] - top[1]) * blend
      data[i + 2] = top[2] + (bottom[2] - top[2]) * blend
      data[i + 3] = 255
    }
  }
  patchCtx.putImageData(image, 0, 0)

  // The patch is the same skin as the head, but the box is rounded to whole
  // pixels while the layer keeps its fractional offset; without a soft border
  // that half-pixel difference shows up as a rectangle.
  const fade = document.createElement('canvas')
  fade.width = width
  fade.height = height
  const fadeCtx = fade.getContext('2d')
  if (fadeCtx) {
    const feather = Math.max(1, Math.min(5, Math.round(Math.min(width, height) * 0.1)))
    try {
      fadeCtx.filter = `blur(${feather}px)`
    } catch {
      // Canvas filters are unsupported in some WebViews; the patch is still
      // skin, so an unblurred border is harmless.
    }
    fadeCtx.fillStyle = '#fff'
    fadeCtx.fillRect(feather, feather, width - feather * 2, height - feather * 2)
  }
  ctx.save()
  ctx.drawImage(patch, 0, 0)
  if (fadeCtx) {
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(fade, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
  }
  ctx.restore()
}

/** Warm shadow and bounce that make a photographic interior sit in the lips. */
function paintInteriorShading(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  window: CavityWindow,
): void {
  const top = ctx.createLinearGradient(0, window.top, 0, window.top + window.height * 0.3)
  top.addColorStop(0, 'rgba(34, 9, 13, 0.42)')
  top.addColorStop(0.45, 'rgba(34, 9, 13, 0.16)')
  top.addColorStop(1, 'rgba(34, 9, 13, 0)')
  ctx.fillStyle = top
  ctx.fillRect(0, 0, width, height)

  const floor = ctx.createLinearGradient(
    0,
    window.top + window.height * 0.62,
    0,
    window.top + window.height,
  )
  floor.addColorStop(0, 'rgba(188, 92, 78, 0)')
  floor.addColorStop(1, 'rgba(188, 92, 78, 0.18)')
  ctx.fillStyle = floor
  ctx.fillRect(0, 0, width, height)

  const sides = ctx.createLinearGradient(
    window.cx - window.width * 0.5,
    0,
    window.cx + window.width * 0.5,
    0,
  )
  sides.addColorStop(0, 'rgba(30, 8, 12, 0.34)')
  sides.addColorStop(0.2, 'rgba(30, 8, 12, 0)')
  sides.addColorStop(0.8, 'rgba(30, 8, 12, 0)')
  sides.addColorStop(1, 'rgba(30, 8, 12, 0.34)')
  ctx.fillStyle = sides
  ctx.fillRect(0, 0, width, height)
}

/**
 * How much of the reference inside the aperture actually looks like the
 * inside of a mouth.
 *
 * An image model told to part the lips slightly answers with a thin gap, and
 * stretching that gap over the full cavity turns two rows of teeth into a
 * wall of white. Measuring the share of dark pixels and tooth-white pixels
 * lets the bake reject that answer instead of shipping it.
 */
function referenceCoverage(
  reference: HTMLCanvasElement,
  box: Rect,
  envelope: Point[],
): number {
  const ctx = reference.getContext('2d', { willReadFrequently: true })
  if (!ctx) return 1
  const sx = Math.max(0, Math.floor(box.x))
  const sy = Math.max(0, Math.floor(box.y))
  const w = Math.min(reference.width - sx, Math.ceil(box.w))
  const h = Math.min(reference.height - sy, Math.ceil(box.h))
  if (w <= 0 || h <= 0) return 0
  let image: ImageData
  try {
    image = ctx.getImageData(sx, sy, w, h)
  } catch {
    return 1
  }
  const data = image.data
  let total = 0
  let inside = 0
  for (let y = 1; y < h; y += 2) {
    for (let x = 1; x < w; x += 2) {
      if (!pointInPolygon({ x: sx + x, y: sy + y }, envelope)) continue
      total += 1
      const i = (y * w + x) * 4
      if (data[i + 3] < 8) continue
      const r = data[i] / 255
      const g = data[i + 1] / 255
      const b = data[i + 2] / 255
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const saturation = max > 0 ? (max - min) / max : 0
      // The inside of a mouth is dark; teeth are bright and almost neutral.
      // Skin is bright but warm, so it does not count as either.
      if (luma < 0.42 || (luma > 0.62 && saturation < 0.12)) inside += 1
    }
  }
  if (total < 24) return 1
  return inside / total
}

/**
 * Paints a stylised but readable mouth interior.
 *
 * The cavity is a fixed picture: the lips slide over it, so its features have
 * to be laid out for the opening at full openness. Teeth are placed against
 * the lifted upper lip, the tongue rises from the lower lip, and the palate
 * stays in shadow. Everything is deliberately soft-edged; a crisp vector
 * shape at this size reads as a hole rather than as anatomy.
 */
function paintCavityInterior(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  window: CavityWindow,
  mouthWidth: number,
  mouthHeight: number,
  drawTeeth: boolean,
): void {
  const cx = window.cx
  const windowTop = window.top
  const windowHeight = window.height
  const windowBottom = windowTop + windowHeight

  const top = windowTop - mouthHeight * 0.06
  const bottom = windowBottom + mouthHeight * 0.06
  const base = ctx.createLinearGradient(0, top, 0, bottom)
  base.addColorStop(0, '#241014')
  base.addColorStop(0.22, '#341418')
  base.addColorStop(0.5, '#45181d')
  base.addColorStop(0.68, '#63242a')
  base.addColorStop(0.84, '#833b3a')
  base.addColorStop(1, '#733034')
  ctx.fillStyle = base
  ctx.fillRect(0, 0, width, height)

  // The middle of the window is the roof / back of the mouth: the deepest
  // area, but still a warm burgundy rather than flat black.
  const palate = ctx.createRadialGradient(
    cx,
    windowTop + windowHeight * 0.42,
    0,
    cx,
    windowTop + windowHeight * 0.42,
    mouthWidth * 0.52,
  )
  palate.addColorStop(0, 'rgba(14, 4, 8, 0.36)')
  palate.addColorStop(0.55, 'rgba(24, 7, 11, 0.16)')
  palate.addColorStop(1, 'rgba(24, 7, 11, 0)')
  ctx.fillStyle = palate
  ctx.fillRect(0, 0, width, height)

  // Corners fall away into shadow, so the opening tapers instead of ending in
  // two hard vertical cuts.
  const sides = ctx.createLinearGradient(cx - mouthWidth * 0.5, 0, cx + mouthWidth * 0.5, 0)
  sides.addColorStop(0, 'rgba(24, 7, 12, 0.32)')
  sides.addColorStop(0.22, 'rgba(24, 7, 12, 0)')
  sides.addColorStop(0.78, 'rgba(24, 7, 12, 0)')
  sides.addColorStop(1, 'rgba(24, 7, 12, 0.32)')
  ctx.fillStyle = sides
  ctx.fillRect(0, 0, width, height)

  // Warm bounce from the tongue / mouth floor.
  const floor = ctx.createRadialGradient(
    cx,
    windowTop + windowHeight * 0.78,
    0,
    cx,
    windowTop + windowHeight * 0.78,
    mouthWidth * 0.46,
  )
  floor.addColorStop(0, 'rgba(185, 84, 70, 0.22)')
  floor.addColorStop(1, 'rgba(185, 84, 70, 0)')
  ctx.fillStyle = floor
  ctx.fillRect(0, 0, width, height)

  // Tongue: a rounded mound rising from the lower third of the window.
  const tongueWidth = mouthWidth * 0.58
  const tongueTop = windowTop + windowHeight * 0.54
  const tongueBottom = windowBottom + mouthHeight * 0.08
  const tonguePath = new Path2D()
  tonguePath.moveTo(cx - tongueWidth * 0.5, tongueBottom)
  tonguePath.bezierCurveTo(
    cx - tongueWidth * 0.46,
    tongueTop + windowHeight * 0.1,
    cx - tongueWidth * 0.28,
    tongueTop,
    cx,
    tongueTop,
  )
  tonguePath.bezierCurveTo(
    cx + tongueWidth * 0.28,
    tongueTop,
    cx + tongueWidth * 0.46,
    tongueTop + windowHeight * 0.1,
    cx + tongueWidth * 0.5,
    tongueBottom,
  )
  tonguePath.closePath()
  ctx.save()
  ctx.beginPath()
  const tongueFill = ctx.createLinearGradient(0, tongueTop, 0, tongueBottom)
  tongueFill.addColorStop(0, '#c9706a')
  tongueFill.addColorStop(0.42, '#b24e56')
  tongueFill.addColorStop(1, '#983a48')
  ctx.fillStyle = tongueFill
  ctx.fill(tonguePath)

  ctx.clip(tonguePath)
  const tongueLight = ctx.createRadialGradient(
    cx - tongueWidth * 0.06,
    tongueTop + windowHeight * 0.02,
    0,
    cx,
    tongueTop + windowHeight * 0.04,
    tongueWidth * 0.48,
  )
  tongueLight.addColorStop(0, 'rgba(255, 212, 185, 0.5)')
  tongueLight.addColorStop(0.55, 'rgba(255, 164, 143, 0.14)')
  tongueLight.addColorStop(1, 'rgba(255, 164, 143, 0)')
  ctx.fillStyle = tongueLight
  ctx.fillRect(cx - tongueWidth, tongueTop - 2, tongueWidth * 2, tongueBottom - tongueTop + 4)

  ctx.strokeStyle = 'rgba(124, 40, 50, 0.16)'
  ctx.lineWidth = Math.max(0.8, windowHeight * 0.035)
  ctx.beginPath()
  ctx.moveTo(cx, tongueTop + windowHeight * 0.05)
  ctx.quadraticCurveTo(
    cx - mouthWidth * 0.015,
    tongueTop + windowHeight * 0.15,
    cx,
    tongueBottom - windowHeight * 0.04,
  )
  ctx.stroke()
  ctx.restore()

  // Soft shadow where the tongue passes into the dark of the mouth. It also
  // takes the hard edge off the top of the tongue, which otherwise reads as a
  // pink cut-out pasted into the cavity.
  ctx.save()
  const backShadow = ctx.createLinearGradient(
    0,
    tongueTop - windowHeight * 0.06,
    0,
    tongueTop + windowHeight * 0.12,
  )
  backShadow.addColorStop(0, 'rgba(55, 13, 19, 0)')
  backShadow.addColorStop(0.45, 'rgba(55, 13, 19, 0.34)')
  backShadow.addColorStop(1, 'rgba(55, 13, 19, 0)')
  ctx.fillStyle = backShadow
  ctx.fillRect(
    cx - tongueWidth * 0.54,
    tongueTop - windowHeight * 0.06,
    tongueWidth * 1.08,
    windowHeight * 0.18,
  )
  ctx.restore()

  if (drawTeeth) {
    paintUpperTeeth(ctx, cx, mouthWidth, windowTop, windowHeight)
  }

  // The inner edge of the lower lip: a soft dark arc at the floor of the
  // window, so the tongue does not bleed into the lip.
  const lowerHalf = mouthWidth * 0.44
  const steps = 28
  const lowerY = (x: number): number => {
    const u = Math.min(1, Math.abs((x - cx) / lowerHalf))
    return windowBottom - windowHeight * (0.035 + 0.05 * u * u)
  }
  ctx.save()
  ctx.lineCap = 'round'
  for (const [lineWidth, alpha] of [
    [3.0, 0.09],
    [0.9, 0.16],
  ] as const) {
    ctx.strokeStyle = `rgba(54, 13, 19, ${alpha})`
    ctx.lineWidth = lineWidth
    ctx.beginPath()
    for (let i = 0; i <= steps; i += 1) {
      const x = cx - lowerHalf + (lowerHalf * 2 * i) / steps
      const y = lowerY(x)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
  }
  ctx.restore()
}

/** A curved row of upper teeth that follows the lifted inner lip. */
function paintUpperTeeth(
  ctx: CanvasRenderingContext2D,
  cx: number,
  mouthWidth: number,
  windowTop: number,
  windowHeight: number,
): void {
  const halfSpan = mouthWidth * 0.23
  const left = cx - halfSpan
  const right = cx + halfSpan
  const steps = 36
  const topCenter = windowTop + windowHeight * TEETH_TOP
  const topEdge = windowTop + windowHeight * (TEETH_TOP + 0.06)
  const topY = (x: number): number => {
    const u = (x - cx) / halfSpan
    return topCenter + (topEdge - topCenter) * u * u
  }
  const band = (x: number): number => {
    const u = Math.min(1, Math.abs((x - cx) / halfSpan))
    return windowHeight * (TEETH_BAND - 0.035 * u)
  }
  const traceTop = (): void => {
    for (let i = 0; i <= steps; i += 1) {
      const x = left + ((right - left) * i) / steps
      if (i === 0) ctx.moveTo(x, topY(x))
      else ctx.lineTo(x, topY(x))
    }
  }
  const traceBottom = (): void => {
    for (let i = steps; i >= 0; i -= 1) {
      const x = left + ((right - left) * i) / steps
      const u = (x - cx) / halfSpan
      // Six soft lobes: the lower edge of a row of incisors is scalloped, not
      // a ruler-straight strip.
      const scallop = Math.abs(Math.sin(((u + 1) / 2) * Math.PI * 6)) * windowHeight * 0.014
      ctx.lineTo(x, topY(x) + band(x) - scallop)
    }
  }

  ctx.save()
  ctx.beginPath()
  traceTop()
  traceBottom()
  ctx.closePath()
  const fill = ctx.createLinearGradient(left, 0, right, 0)
  fill.addColorStop(0, 'rgba(250, 245, 234, 0)')
  fill.addColorStop(0.1, 'rgba(250, 245, 234, 0.86)')
  fill.addColorStop(0.9, 'rgba(250, 245, 234, 0.86)')
  fill.addColorStop(1, 'rgba(250, 245, 234, 0)')
  ctx.fillStyle = fill
  ctx.fill()

  ctx.save()
  ctx.clip()
  // Teeth are not uniform white: the gum end is in shadow under the lip and
  // the biting edge is a little cooler and softer.
  const shade = ctx.createLinearGradient(
    0,
    topY(cx) - 1,
    0,
    topY(cx) + band(cx) + 1,
  )
  shade.addColorStop(0, 'rgba(88, 48, 48, 0.3)')
  shade.addColorStop(0.22, 'rgba(255, 255, 255, 0.08)')
  shade.addColorStop(0.58, 'rgba(255, 250, 240, 0)')
  shade.addColorStop(1, 'rgba(146, 92, 86, 0.26)')
  ctx.fillStyle = shade
  ctx.fillRect(left, topY(cx) - 2, right - left, band(cx) + 5)

  // Very soft separations, just enough to read as teeth instead of one strip.
  ctx.strokeStyle = 'rgba(126, 84, 82, 0.2)'
  ctx.lineWidth = 0.7
  for (const u of [-0.8, -0.4, 0, 0.4, 0.8]) {
    const x = cx + halfSpan * u
    ctx.beginPath()
    ctx.moveTo(x, topY(x) + 0.8)
    ctx.lineTo(x, topY(x) + band(x) - 0.8)
    ctx.stroke()
  }
  ctx.restore()

  // The top edge is a shadow under the upper lip, the bottom edge a soft
  // transition back into the dark cavity.
  ctx.lineCap = 'round'
  ctx.strokeStyle = 'rgba(58, 20, 24, 0.36)'
  ctx.lineWidth = 0.9
  ctx.beginPath()
  traceTop()
  ctx.stroke()
  ctx.strokeStyle = 'rgba(84, 34, 36, 0.22)'
  ctx.lineWidth = 0.8
  ctx.beginPath()
  traceBottom()
  ctx.stroke()
  ctx.restore()
}

/**
 * Paints the cavity: a skin patch around the opening, the dark interior and a
 * band of upper teeth along its top edge.
 *
 * The teeth sit just under the upper lip and are uncovered when it lifts. The
 * interior is clipped to the largest outline the aperture can reach, so no
 * part of the opening can ever show the baked mouth behind it.
 */
export function createMouthCavityCanvas(options: MouthCavityOptions): HTMLCanvasElement {
  const { source, box, control } = options
  const width = Math.max(1, Math.round(box.w))
  const height = Math.max(1, Math.round(box.h))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas

  const envelope = mouthApertureEnvelope(control)
  const local = envelope.map((point) => ({ x: point.x - box.x, y: point.y - box.y }))
  const window = cavityWindow(envelope, box)
  const mouthWidth = Math.max(1, control.cornerR.x - control.cornerL.x)
  const mouthHeight = Math.max(1, control.lower.y - control.upper.y)

  // The skin patch goes down first: it is what replaces the baked closed mouth
  // while the lips are apart.
  paintSkinBackdrop(ctx, source, box, width, height)

  const interior = document.createElement('canvas')
  interior.width = width
  interior.height = height
  const interiorCtx = interior.getContext('2d')
  if (!interiorCtx) return canvas

  let useReference = Boolean(options.reference)
  if (options.reference) {
    const coverage = referenceCoverage(options.reference, box, envelope)
    if (coverage < REFERENCE_MIN_COVERAGE) {
      useReference = false
      console.warn(
        '[avatar] open-mouth reference is too closed for the cavity; using the painted interior',
        coverage.toFixed(2),
      )
    }
  }

  if (useReference && options.reference) {
    interiorCtx.drawImage(options.reference, -box.x, -box.y)
    paintInteriorShading(interiorCtx, width, height, window)
  } else {
    paintCavityInterior(
      interiorCtx,
      width,
      height,
      window,
      mouthWidth,
      mouthHeight,
      options.drawTeeth !== false,
    )
  }

  // Clip the interior to the aperture outline, with a soft edge so the dark
  // interior meets the lips the way a painted lip does.
  const clip = document.createElement('canvas')
  clip.width = width
  clip.height = height
  const clipCtx = clip.getContext('2d')
  if (clipCtx) {
    try {
      clipCtx.filter = `blur(${ENVELOPE_FEATHER_PX}px)`
    } catch {
      // Ignore unsupported canvas filters; the outline is still exact.
    }
    clipCtx.fillStyle = '#fff'
    clipCtx.fill(envelopePath(local))
    interiorCtx.save()
    interiorCtx.globalCompositeOperation = 'destination-in'
    interiorCtx.drawImage(clip, 0, 0)
    interiorCtx.restore()
  }

  ctx.drawImage(interior, 0, 0)
  return canvas
}
