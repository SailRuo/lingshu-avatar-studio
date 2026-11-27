import { insidePolygon } from '../math'
import { hslToRgb, luma, medianRgb, mixHue, mixRgb, rgbCss, rgbToHsl, saturation, type Rgb } from '../pixels'
import { DEFAULT_MOUTH_COLORS, eyeSpacing, sampleMouthLine } from '../rig'
import type { EyeShape, MouthColors, Pixels, Point } from '../types'

const WARM_WHITE: Rgb = [255, 252, 250]

/** Skin just below the mouth: the chin, which blush and shadow rarely reach. */
export function sampleChin(img: Pixels, mouth: { left: Point; right: Point }, spacing: number): Rgb | null {
  const cx = (mouth.left.x + mouth.right.x) / 2
  const cy = Math.max(mouth.left.y, mouth.right.y)
  const found: Rgb[] = []
  for (let y = Math.round(cy + 0.06 * spacing); y <= cy + 0.18 * spacing; y++) {
    for (let x = Math.round(cx - 0.25 * spacing); x <= cx + 0.25 * spacing; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue
      const o = (y * img.width + x) * 4
      if (img.data[o + 3] < 220) continue
      const c: Rgb = [img.data[o], img.data[o + 1], img.data[o + 2]]
      if (luma(...c) < 90 || saturation(...c) > 0.55) continue
      found.push(c)
    }
  }
  return found.length >= 12 ? medianRgb(found) : null
}

/** The eye white: the light, nearly colourless pixels inside both openings. */
export function sampleEyeWhite(img: Pixels, eyes: EyeShape[]): Rgb | null {
  const found: Rgb[] = []
  for (const eye of eyes) {
    const xs = eye.opening.map((p) => p.x)
    const ys = eye.opening.map((p) => p.y)
    for (let y = Math.floor(Math.min(...ys)); y <= Math.max(...ys); y++) {
      for (let x = Math.floor(Math.min(...xs)); x <= Math.max(...xs); x++) {
        if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue
        if (!insidePolygon(eye.opening, x + 0.5, y + 0.5)) continue
        const o = (y * img.width + x) * 4
        const c: Rgb = [img.data[o], img.data[o + 1], img.data[o + 2]]
        if (img.data[o + 3] > 220 && luma(...c) > 170 && saturation(...c) < 0.2) found.push(c)
      }
    }
  }
  if (found.length < 8) return null
  found.sort((a, b) => luma(...b) - luma(...a))
  return medianRgb(found.slice(0, Math.max(8, Math.round(found.length * 0.3))))
}

/**
 * Mouth colours that belong to the picture: the line is the drawn mouth line,
 * the inside and tongue lean a little towards the skin's warmth, the teeth are
 * the picture's own white. Missing samples fall back to the defaults.
 */
export function autoMouthColors(
  img: Pixels,
  eyes: [EyeShape, EyeShape],
  mouth: { left: Point; right: Point },
): MouthColors {
  const spacing = eyeSpacing(eyes)
  const skin = sampleChin(img, mouth, spacing)
  const skinHue = skin ? rgbToHsl(skin)[0] : 20
  const hue = (base: number) => mixHue(base, skinHue, 0.15)
  const white = sampleEyeWhite(img, eyes)
  return {
    line: sampleMouthLine(img, mouth) ?? DEFAULT_MOUTH_COLORS.line,
    deep: rgbCss(hslToRgb(hue(350), 0.5, 0.22)),
    inner: rgbCss(hslToRgb(hue(350), 0.45, 0.4)),
    tongue: rgbCss(hslToRgb(hue(354), 0.68, 0.7)),
    teeth: white ? rgbCss(mixRgb(white, WARM_WHITE, 0.5)) : DEFAULT_MOUTH_COLORS.teeth,
  }
}
