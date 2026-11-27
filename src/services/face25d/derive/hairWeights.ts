import { makeRandom } from '../math'
import { rgbToLab, type Rgb } from '../pixels'
import { createBodyMesh, setHairWeights } from '../runtime/bodyMesh'
import type { EyeShape, FaceRig, Pixels } from '../types'
import { sampleChin } from './colors'
import { eyeSpacing } from '../rig'

/**
 * Which mesh vertices sit on hair, one byte per vertex. This is what the hair
 * brush paints; the sway weights follow from it through the usual profile
 * (still at the crown, swinging more further out and lower down).
 */
export type HairMembership = Uint8Array

export function membershipFrom(rig: Pick<FaceRig, 'width' | 'height'>, isHair: (x: number, y: number) => boolean): HairMembership {
  const mesh = createBodyMesh(rig.width, rig.height)
  const member = new Uint8Array(mesh.hair.length)
  for (let i = 0; i < member.length; i++) member[i] = isHair(mesh.rest[i * 2], mesh.rest[i * 2 + 1]) ? 1 : 0
  return member
}

export function emptyMembership(rig: Pick<FaceRig, 'width' | 'height'>): HairMembership {
  return new Uint8Array(createBodyMesh(rig.width, rig.height).hair.length)
}

export function weightsFromMembership(rig: FaceRig, member: HairMembership): number[] {
  const mesh = createBodyMesh(rig.width, rig.height)
  setHairWeights(mesh, rig.body, (_x, _y, i) => member[i] === 1)
  return Array.from(mesh.hair, (w) => Math.round(w * 100) / 100)
}

function kmeans(points: Rgb[], k: number, seed = 7): { centers: Rgb[]; labels: Uint8Array } {
  const random = makeRandom(seed)
  const centers: Rgb[] = [points[Math.floor(random() * points.length)]]
  const d2 = new Float64Array(points.length)
  while (centers.length < k) {
    let total = 0
    points.forEach((p, i) => {
      d2[i] = Math.min(...centers.map((c) => (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2))
      total += d2[i]
    })
    let pick = random() * total
    let at = 0
    while (at < points.length - 1 && (pick -= d2[at]) > 0) at++
    centers.push(points[at])
  }
  const labels = new Uint8Array(points.length)
  for (let round = 0; round < 12; round++) {
    const sums = centers.map(() => [0, 0, 0, 0])
    points.forEach((p, i) => {
      let best = 0
      let bestD = Infinity
      centers.forEach((c, j) => {
        const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2
        if (d < bestD) {
          bestD = d
          best = j
        }
      })
      labels[i] = best
      const s = sums[best]
      s[0] += p[0]
      s[1] += p[1]
      s[2] += p[2]
      s[3]++
    })
    sums.forEach((s, j) => {
      if (s[3]) centers[j] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]
    })
  }
  return { centers, labels }
}

/**
 * Hair by colour, for drawings the person segmenter does not understand: the
 * picture around the head is clustered in Lab, the clusters that dominate the
 * band just above the eyes (the fringe) are hair unless they are the skin or
 * a white, and only hair connected to that band counts.
 */
export function hairByColour(img: Pixels, rig: FaceRig): HairMembership | null {
  const { centerX: CX, neckY: N, bottomY: B, faceScale: s } = rig.body
  const f = Math.max(1, Math.ceil(Math.max(img.width, img.height) / 256))
  const gw = Math.ceil(img.width / f)
  const gh = Math.ceil(img.height / f)
  const cell = new Int32Array(gw * gh).fill(-1)
  const points: Rgb[] = []
  for (let gy = 0; gy < gh; gy++) {
    const y = Math.min(img.height - 1, gy * f + (f >> 1))
    if (y < N - 1.6 * s || y > B) continue
    for (let gx = 0; gx < gw; gx++) {
      const x = Math.min(img.width - 1, gx * f + (f >> 1))
      if (Math.abs(x - CX) > 1.4 * s) continue
      const o = (y * img.width + x) * 4
      if (img.data[o + 3] < 200) continue
      cell[gy * gw + gx] = points.length
      points.push(rgbToLab([img.data[o], img.data[o + 1], img.data[o + 2]]))
    }
  }
  if (points.length < 50) return null
  const { centers, labels } = kmeans(points, 5)

  const eyeTop = Math.min(...rig.eyes.flatMap((e) => e.opening.map((p) => p.y)))
  const inBand = (gx: number, gy: number) => {
    const x = gx * f + (f >> 1)
    const y = gy * f + (f >> 1)
    return Math.abs(x - CX) <= 0.5 * s && y >= eyeTop - 0.45 * s && y <= eyeTop - 0.08 * s
  }
  const skinRgb = sampleChin(img, rig.mouth, eyeSpacing(rig.eyes as [EyeShape, EyeShape]))
  const skinLab = skinRgb ? rgbToLab(skinRgb) : null
  const dist = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  const skinCluster = skinLab
    ? centers.reduce((best, c, j) => (dist(c, skinLab) < dist(centers[best], skinLab) ? j : best), 0)
    : -1
  const allowed = centers.map(
    (c, j) => j !== skinCluster && !(c[0] > 85 && Math.hypot(c[1], c[2]) < 12),
  )

  const share = new Array<number>(centers.length).fill(0)
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const p = cell[gy * gw + gx]
      if (p >= 0 && inBand(gx, gy)) share[labels[p]]++
    }
  }
  let top = -1
  share.forEach((n, j) => {
    if (allowed[j] && n > 0 && (top < 0 || n > share[top])) top = j
  })
  if (top < 0) return null
  // Drawn hair is often shaded from dark to light along its length; the
  // lighter strands are other clusters but keep the hue.
  const chroma = (c: Rgb) => Math.hypot(c[1], c[2])
  const hue = (c: Rgb) => (Math.atan2(c[2], c[1]) * 180) / Math.PI
  const sameHue = (c: Rgb) => {
    const t = centers[top]
    if (chroma(c) < 12 || chroma(t) < 12) return false
    return Math.abs(((hue(c) - hue(t) + 540) % 360) - 180) < 25
  }
  const hairCluster = centers.map(
    (c, j) =>
      j === top ||
      (allowed[j] && ((share[j] >= 0.25 * share[top] && dist(c, centers[top]) < 35) || sameHue(c))),
  )

  const isHairCell = (i: number) => cell[i] >= 0 && hairCluster[labels[cell[i]]]
  const hair = new Uint8Array(gw * gh)
  const stack: number[] = []
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const i = gy * gw + gx
      if (inBand(gx, gy) && isHairCell(i)) {
        hair[i] = 1
        stack.push(i)
      }
    }
  }
  while (stack.length) {
    const i = stack.pop()!
    const gx = i % gw
    for (const j of [gx > 0 ? i - 1 : -1, gx < gw - 1 ? i + 1 : -1, i - gw, i + gw]) {
      if (j < 0 || j >= gw * gh || hair[j] || !isHairCell(j)) continue
      hair[j] = 1
      stack.push(j)
    }
  }
  return membershipFrom(rig, (x, y) => {
    const gx = Math.min(gw - 1, Math.max(0, Math.floor(x / f)))
    const gy = Math.min(gh - 1, Math.max(0, Math.floor(y / f)))
    return hair[gy * gw + gx] === 1
  })
}
