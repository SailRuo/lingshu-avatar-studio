import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { beforeAll, describe, expect, it } from 'vitest'
import { shapesFromClicks, type EyeClicks } from '../../src/services/face25d/detect/clicks'
import { raiseCutOpening, refineClickedShapes } from '../../src/services/face25d/detect/animeFit'
import { autoMouthColors } from '../../src/services/face25d/derive/colors'
import { hairByColour, membershipFrom, weightsFromMembership } from '../../src/services/face25d/derive/hairWeights'
import { DEFAULT_MOUTH_COLORS, parseFaceRig } from '../../src/services/face25d/rig'
import { parseRgb } from '../../src/services/face25d/pixels'
import type { EyeShape, Pixels, Point } from '../../src/services/face25d/types'

const rig = parseFaceRig(JSON.parse(readFileSync('public/watermelon/rig.json', 'utf8')))
const eyes = rig.eyes as [EyeShape, EyeShape]
let img: Pixels

beforeAll(async () => {
  const { data, info } = await sharp('public/watermelon/rest.png').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  img = { width: info.width, height: info.height, data: new Uint8ClampedArray(data) }
})

/** The four clicks a user would make on a hand-tuned opening. */
function clicksOf(eye: EyeShape, jitter = 0, seed = 0): EyeClicks {
  const pick = (f: (p: Point) => number) => eye.opening.reduce((a, p) => (f(p) < f(a) ? p : a))
  const j = (p: Point, k: number) => ({ x: p.x + jitter * Math.sin(seed + k * 7.1), y: p.y + jitter * Math.cos(seed + k * 3.3) })
  return {
    outer: j(pick((p) => p.x), 0),
    inner: j(pick((p) => -p.x), 1),
    top: j(pick((p) => p.y), 2),
    bottom: j(pick((p) => -p.y), 3),
  }
}

function meanDistance(points: Point[], ring: Point[]): number {
  const seg = (p: Point, a: Point, b: Point) => {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
  }
  const total = points.reduce(
    (sum, p) => sum + Math.min(...ring.map((a, i) => seg(p, a, ring[(i + 1) % ring.length]))),
    0,
  )
  return total / points.length
}

describe('an eyelid line that cuts through the pupil', () => {
  it('lifts that line to the bright lid and leaves a high line alone', () => {
    const width = 80
    const height = 70
    const data = new Uint8ClampedArray(width * height * 4)
    const iris = { cx: 40, cy: 36, rx: 12, ry: 14 }
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const d = Math.hypot((x + 0.5 - iris.cx) / iris.rx, (y + 0.5 - iris.cy) / iris.ry)
        const v = d < 0.95 ? 40 : 220
        data.set([v, v, v, 255], (y * width + x) * 4)
      }
    }
    const img = { width, height, data }
    const low = [
      { x: 28, y: 36 },
      { x: 52, y: 36 },
      { x: 50, y: 50 },
      { x: 30, y: 50 },
    ]
    const raised = raiseCutOpening(img, low, iris)
    expect(Math.min(...raised.map((p) => p.y))).toBeLessThan(iris.cy - 2)
    expect(Math.max(...raised.map((p) => p.y))).toBeCloseTo(50, 0)
    const high = low.map((p) => ({ x: p.x, y: p.y - 14 }))
    expect(raiseCutOpening(img, high, iris)).toBe(high)
  })
})

describe('fitting a drawn face from ten clicks', () => {
  it('rounds the clicked opening the way anime eyes are drawn', () => {
    const shapes = shapesFromClicks(clicksOf(eyes[0]), clicksOf(eyes[1]), [rig.mouth.left, rig.mouth.right])
    shapes.eyes.forEach((eye, e) => expect(meanDistance(eye.opening, eyes[e].opening)).toBeLessThan(2))
  })

  it('finds the irises', () => {
    for (const jitter of [0, 3]) {
      const shapes = shapesFromClicks(clicksOf(eyes[0], jitter), clicksOf(eyes[1], jitter, 4), [rig.mouth.left, rig.mouth.right])
      const { shapes: fitted } = refineClickedShapes(img, shapes)
      fitted.eyes.forEach((eye, e) => {
        const tuned = eyes[e].iris
        expect(Math.abs(eye.iris.cx - tuned.cx)).toBeLessThan(3)
        expect(Math.abs(eye.iris.cy - tuned.cy)).toBeLessThan(4)
        expect(Math.abs(eye.iris.rx - tuned.rx)).toBeLessThan(3)
        expect(Math.abs(eye.iris.ry - tuned.ry)).toBeLessThan(4)
      })
    }
  })

  it('pulls rough mouth clicks onto the mouth line', () => {
    const rough: [Point, Point] = [
      { x: rig.mouth.left.x - 3, y: rig.mouth.left.y + 3 },
      { x: rig.mouth.right.x + 2, y: rig.mouth.right.y - 3 },
    ]
    const { shapes } = refineClickedShapes(img, shapesFromClicks(clicksOf(eyes[0]), clicksOf(eyes[1]), rough))
    expect(Math.hypot(shapes.mouth.left.x - rig.mouth.left.x, shapes.mouth.left.y - rig.mouth.left.y)).toBeLessThan(4)
    expect(Math.hypot(shapes.mouth.right.x - rig.mouth.right.x, shapes.mouth.right.y - rig.mouth.right.y)).toBeLessThan(4)
  })
})

describe('mouth colours', () => {
  it('lands near the hand-picked colours', () => {
    const colors = autoMouthColors(img, eyes, rig.mouth)
    for (const key of Object.keys(DEFAULT_MOUTH_COLORS) as Array<keyof typeof DEFAULT_MOUTH_COLORS>) {
      const got = parseRgb(colors[key])!
      const want = parseRgb(DEFAULT_MOUTH_COLORS[key])!
      got.forEach((v, c) => expect(Math.abs(v - want[c]), `${key} channel ${c}`).toBeLessThanOrEqual(25))
    }
  })
})

describe('hair', () => {
  it('keeps the tuned weights when fed the tuned hair', () => {
    const blue = membershipFrom(rig, (x, y) => {
      const px = Math.max(0, Math.min(img.width - 1, x | 0))
      const py = Math.max(0, Math.min(img.height - 1, y | 0))
      const o = (py * img.width + px) * 4
      const [r, g, b] = [img.data[o], img.data[o + 1], img.data[o + 2]]
      return b > 95 && b > r + 35 && b > g && r < 140
    })
    expect(weightsFromMembership(rig, blue)).toEqual(rig.hairWeights)
  })

  it('finds drawn hair by colour', () => {
    const member = hairByColour(img, rig)
    expect(member).not.toBeNull()
    const found = weightsFromMembership(rig, member!)
    const tuned = rig.hairWeights!
    let both = 0
    let either = 0
    found.forEach((w, i) => {
      if (w > 0 && tuned[i] > 0) both++
      if (w > 0 || tuned[i] > 0) either++
    })
    expect(both / either).toBeGreaterThan(0.85)
  })
})
