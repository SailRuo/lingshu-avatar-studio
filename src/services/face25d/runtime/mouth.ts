import { clamp, smooth } from '../math'
import { luma, medianRgb, mixRgb, parseRgb, rgbaAt, rgbCss, type Rgb } from '../pixels'
import type { MouthSpec, Pixels } from '../types'

/**
 * Sampled lip and skin characteristics extracted once from the rest picture so
 * the procedural mouth matches the character's art style (anime line-art vs
 * shaded 2.5D/photo lips) without per-frame pixel scanning.
 */
export interface MouthStyle {
  /** 0 = thin anime line-art with bare skin; 1 = full shaded/painted lips. */
  lipPresence: number
  upperLip: Rgb
  lowerLip: Rgb
  skin: Rgb
  /** Feathered lower-lip + under-lip shadow strip extracted from the rest image. */
  lowerLipPatch: HTMLCanvasElement | null
  lowerLipPatchHalfW: number
}

interface MouthFrameGeom {
  cx: number
  cy: number
  cos: number
  sin: number
  halfW: number
}

function mouthGeom(mouth: MouthSpec): MouthFrameGeom {
  const dx = mouth.right.x - mouth.left.x
  const dy = mouth.right.y - mouth.left.y
  const len = Math.max(1, Math.hypot(dx, dy))
  return {
    cx: (mouth.left.x + mouth.right.x) / 2,
    cy: (mouth.left.y + mouth.right.y) / 2,
    cos: dx / len,
    sin: dy / len,
    halfW: len / 2,
  }
}

function sampleLocalRgb(image: Pixels, geom: MouthFrameGeom, u: number, v: number): Rgb | null {
  const x = Math.round(geom.cx + u * geom.cos - v * geom.sin)
  const y = Math.round(geom.cy + u * geom.sin + v * geom.cos)
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null
  const [r, g, b, a] = rgbaAt(image, x, y)
  if (a < 180) return null
  return [r, g, b]
}

function sampleLocalBand(image: Pixels, geom: MouthFrameGeom, u: number, v0: number, v1: number): Rgb {
  let sr = 0
  let sg = 0
  let sb = 0
  let n = 0
  for (let du = -2; du <= 2; du += 2) {
    for (let v = v0; v <= v1; v += 1.5) {
      const c = sampleLocalRgb(image, geom, u + du, v)
      if (!c) continue
      sr += c[0]
      sg += c[1]
      sb += c[2]
      n++
    }
  }
  return n ? [sr / n, sg / n, sb / n] : [230, 200, 190]
}

function bilinearRgba(image: Pixels, x: number, y: number): [number, number, number, number] {
  const x0 = clamp(Math.floor(x), 0, image.width - 1)
  const y0 = clamp(Math.floor(y), 0, image.height - 1)
  const x1 = Math.min(image.width - 1, x0 + 1)
  const y1 = Math.min(image.height - 1, y0 + 1)
  const fx = clamp(x - x0, 0, 1)
  const fy = clamp(y - y0, 0, 1)
  const p00 = rgbaAt(image, x0, y0)
  const p10 = rgbaAt(image, x1, y0)
  const p01 = rgbaAt(image, x0, y1)
  const p11 = rgbaAt(image, x1, y1)
  const out: [number, number, number, number] = [0, 0, 0, 0]
  for (let c = 0; c < 4; c++) {
    const top = p00[c] * (1 - fx) + p10[c] * fx
    const bot = p01[c] * (1 - fx) + p11[c] * fx
    out[c] = top * (1 - fy) + bot * fy
  }
  return out
}

function rgbDist(a: Rgb, b: Rgb): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/**
 * Traces the closed mouth seam curve `v(u)` across `u in [-limit, +limit]` by
 * finding the darkest pixel near the corner-to-corner line and smoothing it.
 */
function traceMouthSeam(image: Pixels, geom: MouthFrameGeom, uMin: number, uMax: number): Float32Array {
  const count = Math.max(1, Math.round(uMax - uMin) + 1)
  const raw = new Float32Array(count)
  const vLo = -Math.max(5, geom.halfW * 0.14)
  const vHi = Math.max(7, geom.halfW * 0.22)
  for (let i = 0; i < count; i++) {
    const u = uMin + i
    let bestV = 0
    let bestScore = Infinity
    for (let v = vLo; v <= vHi; v += 1) {
      const c = sampleLocalRgb(image, geom, u, v)
      if (!c) continue
      const score = luma(c[0], c[1], c[2]) + Math.abs(v) * 1.4
      if (score < bestScore) {
        bestScore = score
        bestV = v
      }
    }
    raw[i] = bestV
  }
  const smoothed = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    let sum = 0
    let wsum = 0
    for (let k = -3; k <= 3; k++) {
      const idx = clamp(i + k, 0, count - 1)
      const w = 4 - Math.abs(k)
      sum += raw[idx] * w
      wsum += w
    }
    smoothed[i] = sum / wsum
  }
  return smoothed
}

/**
 * Wipes the closed mouth seam (and any painted lower lip below it) into a smooth
 * skin surface so the open mouth can sit naturally without vertical streaks or
 * leftover lower-lip ghosts.
 */
export function wipeMouth(image: Pixels, mouth: MouthSpec): void {
  const geom = mouthGeom(mouth)
  const rx = geom.halfW + Math.max(8, geom.halfW * 0.42)
  const ryTop = Math.max(6, geom.halfW * 0.16)
  const ryBot = Math.max(10, geom.halfW * 0.56)

  const pad = Math.ceil(Math.max(rx, ryBot)) + 4
  const x0 = Math.max(0, Math.floor(geom.cx - pad))
  const y0 = Math.max(0, Math.floor(geom.cy - pad))
  const x1 = Math.min(image.width - 1, Math.ceil(geom.cx + pad))
  const y1 = Math.min(image.height - 1, Math.ceil(geom.cy + pad))

  const uSamples = Math.ceil(rx * 2) + 3
  const uStart = -Math.ceil(rx) - 1
  const upperRef: Rgb[] = new Array(uSamples)
  const lowerRef: Rgb[] = new Array(uSamples)
  for (let i = 0; i < uSamples; i++) {
    const u = uStart + i
    upperRef[i] = sampleLocalBand(image, geom, u, -ryTop - 4, -ryTop - 1)
    lowerRef[i] = sampleLocalBand(image, geom, u, ryBot + 1, ryBot + 5)
  }

  const d = image.data
  const stride = image.width
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - geom.cx
      const dy = y - geom.cy
      const u = dx * geom.cos + dy * geom.sin
      const v = -dx * geom.sin + dy * geom.cos
      const ry = v < 0 ? ryTop : ryBot
      const r = Math.hypot(u / rx, v / ry)
      if (r >= 1) continue

      const ui = clamp(Math.round(u - uStart), 0, uSamples - 1)
      const up = upperRef[ui]
      const lo = lowerRef[ui]
      const tv = clamp((v + ryTop) / (ryTop + ryBot), 0, 1)
      const target: Rgb = [
        up[0] + (lo[0] - up[0]) * tv,
        up[1] + (lo[1] - up[1]) * tv,
        up[2] + (lo[2] - up[2]) * tv,
      ]

      const o = (y * stride + x) * 4
      const cur: Rgb = [d[o], d[o + 1], d[o + 2]]
      const inside = smooth(1, 0.74, r)

      let k: number
      if (v < 0) {
        const lumDrop = luma(up[0], up[1], up[2]) - luma(cur[0], cur[1], cur[2])
        const cdist = rgbDist(cur, up)
        k = clamp(Math.max((lumDrop - 2) / 10, (cdist - 26) / 28), 0, 1) * inside
      } else {
        const lumDrop = luma(lo[0], lo[1], lo[2]) - luma(cur[0], cur[1], cur[2])
        const cdist = rgbDist(cur, lo)
        k = clamp(Math.max((lumDrop - 1.5) / 8, (cdist - 10) / 16), 0, 1) * inside
      }
      if (k <= 0.001) continue
      for (let c = 0; c < 3; c++) d[o + c] = Math.round(cur[c] * (1 - k) + target[c] * k)
    }
  }
}

/**
 * Inspects the closed mouth in `rest` to measure lip fullness/colour and extract
 * a clean lower-lip strip for full-lipped characters.
 */
export function analyzeMouthStyle(image: Pixels, mouth: MouthSpec): MouthStyle {
  const geom = mouthGeom(mouth)
  const uHalf = Math.ceil(geom.halfW * 1.15)
  const seam = traceMouthSeam(image, geom, -uHalf, uHalf)

  const skinSamples: Rgb[] = []
  const upperSamples: Rgb[] = []
  const lowerSamples: Rgb[] = []
  const lipDiffs: number[] = []

  const span = Math.max(4, Math.round(geom.halfW * 0.52))
  for (let u = -span; u <= span; u += 2) {
    const sv = seam[clamp(u + uHalf, 0, seam.length - 1)]
    const chin = sampleLocalRgb(image, geom, u, sv + Math.max(12, geom.halfW * 0.58))
    const cheek = sampleLocalRgb(image, geom, u, sv - Math.max(10, geom.halfW * 0.45))
    if (chin) skinSamples.push(chin)
    if (cheek) skinSamples.push(cheek)

    const up = sampleLocalRgb(image, geom, u, sv - Math.max(3, geom.halfW * 0.11))
    const lo = sampleLocalRgb(image, geom, u, sv + Math.max(4, geom.halfW * 0.16))
    if (up) upperSamples.push(up)
    if (lo) lowerSamples.push(lo)
    if (lo && chin) {
      const redLift = lo[0] - lo[1] - (chin[0] - chin[1])
      lipDiffs.push(Math.max(rgbDist(lo, chin), redLift * 2.4))
    }
  }

  const skin = medianRgb(skinSamples) ?? [246, 214, 198]
  const defaultLip = mixRgb(skin, parseRgb(mouth.colors.inner) ?? [170, 75, 82], 0.34)
  const upperLip = medianRgb(upperSamples) ?? defaultLip
  const lowerLip = medianRgb(lowerSamples) ?? defaultLip
  const meanDiff = lipDiffs.length ? lipDiffs.reduce((a, b) => a + b, 0) / lipDiffs.length : 0
  const lipPresence = clamp((meanDiff - 6) / 22, 0, 1)

  let lowerLipPatch: HTMLCanvasElement | null = null
  if (typeof document !== 'undefined' && lipPresence > 0.12) {
    const patchW = Math.max(16, Math.ceil(geom.halfW * 2.24))
    const patchH = Math.max(10, Math.ceil(geom.halfW * 0.44))
    const canvas = document.createElement('canvas')
    canvas.width = patchW
    canvas.height = patchH
    const ctx = canvas.getContext('2d')
    if (ctx) {
      const out = ctx.createImageData(patchW, patchH)
      const seamOffset = Math.max(2.2, geom.halfW * 0.045)
      for (let px = 0; px < patchW; px++) {
        const u = (px / (patchW - 1) - 0.5) * geom.halfW * 2.24
        const sv = seam[clamp(Math.round(u + uHalf), 0, seam.length - 1)]
        const bodyV = sv + seamOffset + Math.max(3.5, geom.halfW * 0.07)
        const bodyX = geom.cx + u * geom.cos - bodyV * geom.sin
        const bodyY = geom.cy + u * geom.sin + bodyV * geom.cos
        const bodyPx = bilinearRgba(image, bodyX, bodyY)
        const bodyLuma = luma(bodyPx[0], bodyPx[1], bodyPx[2])

        const ux = Math.abs(u) / (geom.halfW * 1.1)
        const hAlpha = smooth(1, 0.55, ux)
        for (let py = 0; py < patchH; py++) {
          const v = sv + seamOffset + py
          const sx = geom.cx + u * geom.cos - v * geom.sin
          const sy = geom.cy + u * geom.sin + v * geom.cos
          const sp = bilinearRgba(image, sx, sy)
          let r = sp[0]
          let g = sp[1]
          let b = sp[2]
          if (py < 4) {
            const pLuma = luma(r, g, b)
            const dark = clamp((bodyLuma - pLuma - 4) / 18, 0, 1) * (1 - py / 4)
            r = r * (1 - dark) + bodyPx[0] * dark
            g = g * (1 - dark) + bodyPx[1] * dark
            b = b * (1 - dark) + bodyPx[2] * dark
          }
          const vAlpha = smooth(1, 0.22, py / Math.max(1, patchH - 1))
          const o = (py * patchW + px) * 4
          out.data[o] = Math.round(r)
          out.data[o + 1] = Math.round(g)
          out.data[o + 2] = Math.round(b)
          out.data[o + 3] = Math.round(sp[3] * hAlpha * vAlpha)
        }
      }
      ctx.putImageData(out, 0, 0)
      lowerLipPatch = canvas
    }
  }

  return {
    lipPresence,
    upperLip,
    lowerLip,
    skin,
    lowerLipPatch,
    lowerLipPatchHalfW: geom.halfW * 1.12,
  }
}

const FALLBACK_STYLE: MouthStyle = {
  lipPresence: 0,
  upperLip: [220, 165, 160],
  lowerLip: [225, 175, 170],
  skin: [246, 214, 198],
  lowerLipPatch: null,
  lowerLipPatchHalfW: 1,
}

function rgba(rgb: Rgb, a: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${clamp(a, 0, 1)})`
}

function sampleColor(css: string, fallback: Rgb): Rgb {
  return parseRgb(css) ?? fallback
}

function evalCubic(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3
}

/**
 * Evaluates the lower mouth opening curve y(u) for u in [-w, +w], matching the
 * cubic Bezier `(w, -up) -> (w * round, h * 1.18) -> (-w * round, h * 1.18) -> (-w, -up)`.
 */
function lowerLipCurveY(u: number, w: number, h: number, up: number, roundCtrl: number): number {
  const s = clamp(u / Math.max(1e-4, w), -1, 1)
  let t = (1 - s) * 0.5
  for (let iter = 0; iter < 2; iter++) {
    const mt = 1 - t
    const x = mt * mt * mt + 3 * mt * mt * t * roundCtrl - 3 * mt * t * t * roundCtrl - t * t * t
    const dx = -3 * mt * mt + 3 * (mt * mt - 2 * mt * t) * roundCtrl - 3 * (2 * mt * t - t * t) * roundCtrl - 3 * t * t
    if (Math.abs(dx) > 1e-4) t = clamp(t - (x - s) / dx, 0, 1)
  }
  return evalCubic(-up, h * 1.18, h * 1.18, -up, t)
}

interface UpperLipShape {
  peakY: number
  midY: number
  sideY: number
}

/**
 * Upper lip contour: arches smoothly upward as the mouth opens (`h` grows) with
 * a delicate Cupid's bow, so wide openings read as rounded natural mouths rather
 * than flat-topped D-cutouts. On smiles, only the corners lift.
 */
function upperLipShape(
  halfCorners: number,
  h: number,
  lift: number,
  up: number,
  smile: number,
  spread: number,
): UpperLipShape {
  const openArch = Math.max(lift * 1.4, h * 0.24, halfCorners * 0.085)
  const bowArch = openArch * (1 - 0.52 * smile) * (1 + 0.08 * Math.max(0, spread))
  const dip = Math.max(lift * 0.3, halfCorners * 0.032) * (1 - 0.72 * smile)
  const centerBase = -up * 0.14
  const peakY = centerBase - bowArch
  const midY = centerBase - bowArch + dip
  const sideY = -up * 0.6 - bowArch * 0.68
  return { peakY, midY, sideY }
}

/**
 * Draws a tapered stroke along a sequence of points sampled across a lip curve,
 * narrowing cleanly to points at the corners instead of a closed cartoon wire border.
 */
function drawTaperedCurve(
  g: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number }>,
  widthAt: (u01: number) => number,
  color: Rgb,
  alphaAt: (u01: number) => number,
): void {
  if (points.length < 2) return
  g.save()
  g.lineCap = 'round'
  g.lineJoin = 'round'
  for (let i = 0; i < points.length - 1; i++) {
    const u01 = (i + 0.5) / (points.length - 1)
    const lw = widthAt(u01)
    const a = alphaAt(u01)
    if (lw <= 0.15 || a <= 0.01) continue
    g.beginPath()
    g.moveTo(points[i].x, points[i].y)
    g.lineTo(points[i + 1].x, points[i + 1].y)
    g.strokeStyle = rgba(color, a)
    g.lineWidth = lw
    g.stroke()
  }
  g.restore()
}

/**
 * The open mouth, shaped by `open` (0..1), `smile` (0..1) and optional vowel
 * articulation `spread` (-1 = rounded o/u, +1 = spread i/e).
 */
export function drawMouth(
  g: CanvasRenderingContext2D,
  mouth: MouthSpec,
  open: number,
  smile = 0,
  cornerLift = 0,
  style: MouthStyle = FALLBACK_STYLE,
  spread = 0,
): void {
  const { left, right, range, colors } = mouth
  const o = clamp(open, 0, 1)
  const sp = clamp(spread, -1, 1)
  const halfCorners = Math.hypot(right.x - left.x, right.y - left.y) / 2
  const mix = ([a, b]: [number, number]) => a + (b - a) * o

  // Start near resting corners for small openings, pulling gently inward on wide "ah" / rounded "o".
  const wideRest = halfCorners * 0.88
  const wideOpen = halfCorners * (0.82 + 0.08 * smile + 0.08 * Math.max(0, sp))
  const rawW = wideRest + (wideOpen - wideRest) * o
  const w = clamp(
    rawW * (1 + 0.1 * sp) * (1 - 0.18 * Math.max(0, -sp)),
    halfCorners * 0.56,
    halfCorners + 2,
  )
  const fullLipScale = 1 - 0.18 * style.lipPresence
  const h = Math.max(1.4, mix(range.h) * (1 - 0.08 * sp) * fullLipScale)
  const lift = mix(range.lift) * (1 + 0.08 * Math.max(0, sp))
  const up = cornerLift * 0.52 * smile
  const roundCtrl = 0.8 + 0.1 * smile - 0.1 * Math.max(0, -sp)

  const lineRgb = sampleColor(colors.line, [105, 66, 66])
  const deepRgb = sampleColor(colors.deep, [92, 30, 42])
  const innerRgb = sampleColor(colors.inner, [150, 56, 68])
  const tongueRaw = sampleColor(colors.tongue, [232, 126, 136])
  const teethRaw = sampleColor(colors.teeth, [255, 252, 250])
  const roofRgb = mixRgb(deepRgb, [18, 6, 10], 0.6)

  // Warm ivory teeth & muted deep tongue harmonize with skin lighting instead of neon stickers.
  const skinLuma = luma(style.skin[0], style.skin[1], style.skin[2])
  const lightScale = clamp(skinLuma / 215, 0.64, 0.98)
  const warmIvory = mixRgb(style.skin, [252, 242, 232], 0.68)
  const teethBase = mixRgb(teethRaw, warmIvory, 0.36)
  const teethRgb: Rgb = [
    teethBase[0] * lightScale,
    teethBase[1] * lightScale * 0.985,
    teethBase[2] * lightScale * 0.965,
  ]
  const tongueRgb = mixRgb(
    mixRgb(tongueRaw, deepRgb, 0.4),
    style.lowerLip,
    0.2 * style.lipPresence,
  )

  // Chibi line-art stays light; 2.5D/semi-realistic faces get sculpted upper & lower lips.
  const isBareChibi = style.lipPresence < 0.08 && halfCorners < range.h[1] * 0.85
  const lipVis = isBareChibi ? 0.24 : Math.max(0.82, style.lipPresence)
  const lipRose: Rgb = [196, 108, 106]
  const roseBase = mixRgb(innerRgb, lipRose, 0.72)
  const synthLower = mixRgb(style.skin, roseBase, 0.42)
  const synthUpper = mixRgb(style.skin, mixRgb(roseBase, lineRgb, 0.22), 0.56)
  const lowerLipTone = style.lipPresence > 0.35 ? mixRgb(style.lowerLip, synthLower, 0.25) : synthLower
  const upperLipTone =
    style.lipPresence > 0.35
      ? mixRgb(mixRgb(style.upperLip, lowerLipTone, 0.3), synthUpper, 0.35)
      : synthUpper
  const shadowColor = mixRgb(style.skin, [76, 42, 40], 0.48)

  const ul = upperLipShape(halfCorners, h, lift, up, smile, sp)

  g.save()
  g.translate((left.x + right.x) / 2, (left.y + right.y) / 2)
  g.rotate(Math.atan2(right.y - left.y, right.x - left.x))

  const traceUpper = (p: Path2D) => {
    p.moveTo(-w, -up)
    p.bezierCurveTo(-w * 0.72, ul.sideY, -w * 0.34, ul.peakY, 0, ul.midY)
    p.bezierCurveTo(w * 0.34, ul.peakY, w * 0.72, ul.sideY, w, -up)
  }

  const openPath = new Path2D()
  traceUpper(openPath)
  openPath.bezierCurveTo(w * roundCtrl, h * 1.18, -w * roundCtrl, h * 1.18, -w, -up)
  openPath.closePath()

  // 1. Soft sculpted 2.5D upper/lower lips, corner dimples, glossy highlight, and chin shadow.
  const lowerBand = Math.max(6.5, halfCorners * (0.24 + 0.14 * lipVis))
  const upperBand = Math.max(6, halfCorners * (0.2 + 0.1 * lipVis))
  g.save()

  // Soft cheek-dimple shading at the mouth corners so the corners tuck into the face.
  const cornerR = Math.max(3, halfCorners * 0.14)
  const cornerDimpleA = (0.11 + 0.1 * lipVis) * (0.45 + 0.55 * o)
  for (const side of [-1, 1]) {
    const cx = side * w
    const cy = -up
    const cGrad = g.createRadialGradient(cx, cy, 0, cx, cy, cornerR)
    cGrad.addColorStop(0, rgba(shadowColor, cornerDimpleA))
    cGrad.addColorStop(1, rgba(shadowColor, 0))
    g.fillStyle = cGrad
    g.beginPath()
    g.arc(cx, cy, cornerR, 0, Math.PI * 2)
    g.fill()
  }

  const shadowDrop = h * 0.94 + lowerBand * 0.92
  const chinGrad = g.createRadialGradient(0, shadowDrop, w * 0.08, 0, shadowDrop, w * 0.74)
  chinGrad.addColorStop(0, rgba(shadowColor, (0.1 + 0.16 * lipVis) * (0.45 + 0.55 * o)))
  chinGrad.addColorStop(1, rgba(shadowColor, 0))
  g.fillStyle = chinGrad
  g.beginPath()
  g.ellipse(0, shadowDrop, w * 0.74, Math.max(2.5, lowerBand * 0.48), 0, 0, Math.PI * 2)
  g.fill()

  if (style.lowerLipPatch && style.lipPresence > 0.12) {
    const patch = style.lowerLipPatch
    const patchAlpha = clamp((style.lipPresence - 0.12) / 0.32, 0, 1)
    const slices = 18
    const sliceW = patch.width / slices
    const targetSpan = Math.max(w, halfCorners * 0.92) * 2 * (style.lowerLipPatchHalfW / Math.max(1, halfCorners))
    const destSliceW = targetSpan / slices
    g.globalAlpha = patchAlpha
    for (let i = 0; i < slices; i++) {
      const uMid = ((i + 0.5) / slices - 0.5) * targetSpan
      const yAnchor = Math.abs(uMid) <= w ? lowerLipCurveY(uMid, w, h, up, roundCtrl) : -up
      g.drawImage(
        patch,
        i * sliceW,
        0,
        sliceW + 0.5,
        patch.height,
        uMid - destSliceW * 0.52,
        yAnchor - 1.5,
        destSliceW * 1.05,
        patch.height,
      )
    }
    g.globalAlpha = 1
  }

  // Sculpted lower-lip cushion with gentle bottom-edge shading and soft volume highlight.
  const lowerFleshAlpha = (0.42 + 0.3 * lipVis) * (style.lowerLipPatch ? 0.52 : 1)
  const lipPath = new Path2D()
  lipPath.moveTo(-w * 0.98, -up)
  lipPath.bezierCurveTo(-w * roundCtrl, h * 1.18, w * roundCtrl, h * 1.18, w * 0.98, -up)
  lipPath.bezierCurveTo(w * 0.7, h * 1.18 + lowerBand, -w * 0.7, h * 1.18 + lowerBand, -w * 0.98, -up)
  lipPath.closePath()
  const lipGrad = g.createLinearGradient(0, h * 0.74, 0, h * 0.98 + lowerBand)
  lipGrad.addColorStop(0, rgba(lowerLipTone, lowerFleshAlpha))
  lipGrad.addColorStop(0.52, rgba(lowerLipTone, lowerFleshAlpha * 0.72))
  lipGrad.addColorStop(0.84, rgba(mixRgb(lowerLipTone, shadowColor, 0.35), lowerFleshAlpha * 0.36))
  lipGrad.addColorStop(1, rgba(lowerLipTone, 0))
  g.fillStyle = lipGrad
  g.fill(lipPath)

  // Two-layer lower-lip specular sheen (broad glow + crisp moist center highlight) on 2.5D faces.
  if (!isBareChibi) {
    const hiY = h * 0.96 + lowerBand * 0.36
    const hiAlpha = 0.3 + 0.16 * lipVis
    const hiGrad = g.createRadialGradient(0, hiY, 0, 0, hiY, w * 0.44)
    hiGrad.addColorStop(0, rgba([255, 250, 246], hiAlpha))
    hiGrad.addColorStop(0.38, rgba([255, 248, 244], hiAlpha * 0.55))
    hiGrad.addColorStop(1, rgba([255, 248, 244], 0))
    g.fillStyle = hiGrad
    g.beginPath()
    g.ellipse(0, hiY, w * 0.44, Math.max(2, lowerBand * 0.3), 0, 0, Math.PI * 2)
    g.fill()
  }

  // Sculpted upper-lip Cupid's bow body above the opening (visibly shaded even on pale porcelain skin).
  const upFleshAlpha = (0.58 + 0.26 * lipVis) * (1 - 0.25 * style.lipPresence)
  if (upFleshAlpha > 0.04) {
    const bowPeak = ul.peakY - upperBand * 1.02
    const bowMid = ul.midY - upperBand * 0.68
    const upLip = new Path2D()
    traceUpper(upLip)
    upLip.bezierCurveTo(w * 0.62, ul.sideY - upperBand * 0.42, w * 0.3, bowPeak, 0, bowMid)
    upLip.bezierCurveTo(-w * 0.3, bowPeak, -w * 0.62, ul.sideY - upperBand * 0.42, -w, -up)
    upLip.closePath()
    const upGrad = g.createLinearGradient(0, bowPeak, 0, -up)
    upGrad.addColorStop(0, rgba(upperLipTone, 0))
    upGrad.addColorStop(0.28, rgba(upperLipTone, upFleshAlpha * 0.72))
    upGrad.addColorStop(0.76, rgba(upperLipTone, upFleshAlpha))
    upGrad.addColorStop(1, rgba(mixRgb(upperLipTone, shadowColor, 0.26), upFleshAlpha))
    g.fillStyle = upGrad
    g.fill(upLip)

    if (!isBareChibi) {
      const bowHiY = bowMid
      const bowHi = g.createRadialGradient(0, bowHiY, 0, 0, bowHiY, w * 0.3)
      bowHi.addColorStop(0, rgba([255, 250, 246], 0.24 * lipVis))
      bowHi.addColorStop(1, rgba([255, 250, 246], 0))
      g.fillStyle = bowHi
      g.beginPath()
      g.ellipse(0, bowHiY, w * 0.3, Math.max(1.3, upperBand * 0.24), 0, 0, Math.PI * 2)
      g.fill()
    }
  }
  g.restore()

  // 2. Mouth cavity interior: deep throat gradient + corner occlusion.
  const cavityGrad = g.createLinearGradient(0, ul.peakY, 0, h)
  cavityGrad.addColorStop(0, rgbCss(roofRgb))
  cavityGrad.addColorStop(0.5, rgbCss(deepRgb))
  cavityGrad.addColorStop(1, rgbCss(mixRgb(innerRgb, deepRgb, 0.35)))
  g.fillStyle = cavityGrad
  g.fill(openPath)

  g.save()
  g.clip(openPath)

  const cornerShade = g.createLinearGradient(-w, 0, w, 0)
  cornerShade.addColorStop(0, rgba(roofRgb, 0.78))
  cornerShade.addColorStop(0.24, rgba(roofRgb, 0))
  cornerShade.addColorStop(0.76, rgba(roofRgb, 0))
  cornerShade.addColorStop(1, rgba(roofRgb, 0.78))
  g.fillStyle = cornerShade
  g.fillRect(-w - 2, ul.peakY - 4, w * 2 + 4, h - ul.peakY + 12)

  // 3. Sculpted, softly feathered tongue tucked deep inside the cavity.
  const tongueAlpha = smooth(0.18, 0.52, o)
  if (tongueAlpha > 0.01) {
    g.save()
    g.globalAlpha = tongueAlpha
    const tW = w * 0.64
    const tTop = h * (0.52 - 0.04 * o)
    const tBot = h * 1.22
    const tCy = h * 0.88
    const tPath = new Path2D()
    tPath.moveTo(-tW, tBot)
    tPath.bezierCurveTo(-tW * 0.76, tTop, -tW * 0.22, tTop * 0.94, 0, tTop * 1.05)
    tPath.bezierCurveTo(tW * 0.22, tTop * 0.94, tW * 0.76, tTop, tW, tBot)
    tPath.closePath()

    const tGrad = g.createRadialGradient(0, tCy, tW * 0.06, 0, tCy, Math.max(tW, h * 0.55))
    tGrad.addColorStop(0, rgbCss(tongueRgb))
    tGrad.addColorStop(0.58, rgbCss(mixRgb(tongueRgb, deepRgb, 0.52)))
    tGrad.addColorStop(1, rgba(deepRgb, 0))
    g.fillStyle = tGrad
    g.fill(tPath)
    g.restore()
  }

  // Subtle shadowed hint of lower teeth when wide open.
  const lowerTeethAlpha = smooth(0.72, 1, o) * 0.16
  if (lowerTeethAlpha > 0.01 && h > 8) {
    g.save()
    g.globalAlpha = lowerTeethAlpha
    const ltW = w * 0.56
    const ltTop = h * 0.86
    g.fillStyle = rgbCss(mixRgb(teethRgb, deepRgb, 0.62))
    g.beginPath()
    g.ellipse(0, ltTop + 4, ltW, Math.max(2, h * 0.16), 0, Math.PI, Math.PI * 2)
    g.fill()
    g.restore()
  }

  // 4. Warm ivory upper dental arch recessed under the upper lip with subtle tooth contours.
  const teethAlpha = smooth(0.06, 0.3, o) * clamp(0.74 + 0.26 * smile + 0.14 * sp, 0.52, 1)
  if (teethAlpha > 0.01 && h > 2.2) {
    g.save()
    g.globalAlpha = teethAlpha
    const teethW = w * 0.78
    const teethDrop = clamp(h * (0.29 + 0.08 * smile), 2.2, Math.max(4, range.h[1] * 0.33))
    const archTop = ul.peakY - 6
    const archCenterY = ul.midY + teethDrop
    const archSideY = ul.sideY + teethDrop * 0.25

    const teethPath = new Path2D()
    teethPath.moveTo(-teethW, archTop)
    teethPath.lineTo(teethW, archTop)
    teethPath.lineTo(teethW, archSideY)
    teethPath.bezierCurveTo(teethW * 0.55, archCenterY * 0.94 + archSideY * 0.06, teethW * 0.22, archCenterY, 0, archCenterY * 0.98)
    teethPath.bezierCurveTo(-teethW * 0.22, archCenterY, -teethW * 0.55, archCenterY * 0.94 + archSideY * 0.06, -teethW, archSideY)
    teethPath.closePath()

    const tShade = g.createLinearGradient(-teethW, 0, teethW, 0)
    const edgeTeeth = mixRgb(teethRgb, deepRgb, 0.48)
    const midTeeth = mixRgb(teethRgb, deepRgb, 0.14)
    tShade.addColorStop(0, rgbCss(edgeTeeth))
    tShade.addColorStop(0.24, rgbCss(midTeeth))
    tShade.addColorStop(0.5, rgbCss(teethRgb))
    tShade.addColorStop(0.76, rgbCss(midTeeth))
    tShade.addColorStop(1, rgbCss(edgeTeeth))
    g.fillStyle = tShade
    g.fill(teethPath)

    // Soft bottom roll-off and faint tooth divisions so teeth read naturally at high zoom.
    if (teethDrop > 3.2) {
      g.strokeStyle = rgba(edgeTeeth, 0.18)
      g.lineWidth = Math.max(0.7, w * 0.018)
      g.stroke(teethPath)

      for (const frac of [-0.26, 0, 0.26]) {
        const tx = teethW * frac
        const divGrad = g.createLinearGradient(tx, archCenterY - teethDrop * 0.65, tx, archCenterY)
        divGrad.addColorStop(0, rgba(midTeeth, 0))
        divGrad.addColorStop(1, rgba(edgeTeeth, 0.18))
        g.strokeStyle = divGrad
        g.lineWidth = Math.max(0.65, w * 0.016)
        g.beginPath()
        g.moveTo(tx, archCenterY - teethDrop * 0.65)
        g.lineTo(tx, archCenterY - 0.4)
        g.stroke()
      }
    }

    // Upper-lip occlusion shadow blended smoothly from the lip edge.
    const castGrad = g.createLinearGradient(0, ul.midY - 1, 0, archCenterY)
    castGrad.addColorStop(0, rgba(roofRgb, 0.2))
    castGrad.addColorStop(0.36, rgba(roofRgb, 0.04))
    castGrad.addColorStop(1, rgba(roofRgb, 0))
    g.fillStyle = castGrad
    g.fill(teethPath)
    g.restore()
  }

  // Soft inner lip roll-in shadow so the opening blends smoothly into the lip flesh.
  const rimTone = isBareChibi ? roofRgb : mixRgb(upperLipTone, roofRgb, 0.55)
  g.strokeStyle = rgba(rimTone, isBareChibi ? 0.34 : 0.26)
  g.lineWidth = Math.max(1.8, Math.min(4.4, h * 0.14))
  g.lineJoin = 'round'
  g.stroke(openPath)

  g.restore()

  // 5. Tapered upper lip line + subtle lower accent (never a hard vector cutout loop).
  const baseLineW = Math.max(1, range.h[1] / 21)
  const upperPts: Array<{ x: number; y: number }> = []
  const steps = 16
  for (let i = 0; i <= steps; i++) {
    const u01 = i / steps
    if (u01 <= 0.5) {
      const t = u01 * 2
      upperPts.push({
        x: evalCubic(-w, -w * 0.72, -w * 0.34, 0, t),
        y: evalCubic(-up, ul.sideY, ul.peakY, ul.midY, t),
      })
    } else {
      const t = (u01 - 0.5) * 2
      upperPts.push({
        x: evalCubic(0, w * 0.34, w * 0.72, w, t),
        y: evalCubic(ul.midY, ul.peakY, ul.sideY, -up, t),
      })
    }
  }
  const upperInk = isBareChibi
    ? mixRgb(lineRgb, roofRgb, 0.36)
    : mixRgb(roofRgb, upperLipTone, 0.45)
  const upperMaxA = isBareChibi ? 0.88 : 0.3
  drawTaperedCurve(
    g,
    upperPts,
    (u01) => {
      const edge = 1 - Math.abs(u01 * 2 - 1)
      return baseLineW * (0.25 + (isBareChibi ? 0.72 : 0.38) * Math.sqrt(edge))
    },
    upperInk,
    (u01) => {
      const edge = 1 - Math.abs(u01 * 2 - 1)
      return (isBareChibi ? 0.35 : 0.12) + (upperMaxA - (isBareChibi ? 0.35 : 0.12)) * Math.sqrt(edge)
    },
  )

  const lowerLineStrength = isBareChibi ? 0.5 : 0.18 + 0.16 * (1 - lipVis)
  const lowerPts: Array<{ x: number; y: number }> = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    lowerPts.push({
      x: evalCubic(w, w * roundCtrl, -w * roundCtrl, -w, t),
      y: evalCubic(-up, h * 1.18, h * 1.18, -up, t),
    })
  }
  drawTaperedCurve(
    g,
    lowerPts,
    (u01) => {
      const center = Math.sin(u01 * Math.PI)
      return baseLineW * (0.3 + 0.4 * center)
    },
    mixRgb(lineRgb, lowerLipTone, 0.45),
    (u01) => {
      const center = Math.sin(u01 * Math.PI)
      return lowerLineStrength * center * center
    },
  )

  g.restore()
}
