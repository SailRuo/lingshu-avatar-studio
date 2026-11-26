import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createBodyMesh, deform, type Pose } from '../../src/services/face25d/runtime/bodyMesh'
import { buildEyeLayers, placeEye } from '../../src/services/face25d/runtime/eyes'
import { wipeMouth } from '../../src/services/face25d/runtime/mouth'
import { MotionState } from '../../src/services/face25d/runtime/motion'
import { deriveRig, parseFaceRig } from '../../src/services/face25d/rig'
import type { EyeShape, Pixels } from '../../src/services/face25d/types'

const watermelon = parseFaceRig(JSON.parse(readFileSync('public/watermelon/rig.json', 'utf8')))

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** public/watermelon.html's deform, constants and all, as the reference. */
function referenceDeform(rest: Float32Array, hair: Float32Array, pose: Pose): Float32Array {
  const CX = 568
  const RX = 230
  const RY = 210
  const NECK = 548
  const bodyAt = (x: number, y: number): [number, number] => {
    const lift = 1 - smooth(830, 990, y)
    const shoulder = smooth(530, 600, y) * (1 - smooth(660, 760, y))
    let dx = (x - CX) * 0.015 * pose.breath * shoulder
    let dy = -pose.breath * 4 * lift
    const yawB = pose.bodyYaw / 30
    const u = Math.max(-1.4, Math.min(1.4, (x - CX) / 300))
    dx += yawB * 300 * 0.08 * Math.pow(Math.max(lift, 0.001), 1.1) * (1 - 0.16 * u * u)
    const rollB = ((pose.bodyRoll * Math.PI) / 180) * lift * 0.55
    if (rollB) {
      const rx = x - CX
      const ry = y - 1000
      const c = Math.cos(rollB)
      const s = Math.sin(rollB)
      dx += rx * (c - 1) - ry * s
      dy += rx * s + ry * (c - 1)
    }
    return [dx, dy]
  }
  const out = new Float32Array(rest.length)
  const neck = bodyAt(CX, NECK)
  const yaw = (pose.ax / 30) * 0.22
  const py = pose.ay / 30
  const pitch = py * (1 - 0.25 * py * py) * 0.34
  const roll = ((pose.az * Math.PI) / 180) * 0.9
  const sy = Math.sin(yaw)
  const sp = Math.sin(pitch)
  const cr = Math.cos(roll)
  const sr = Math.sin(roll)
  const shiftX = 0.7 * sy * RX
  const shiftY = -0.08 * sp * RY
  const hx = pose.hairX + Math.sin(pose.t * 1.15) * 11 + Math.sin(pose.t * 2.35 + 0.6) * 4
  for (let i = 0; i < hair.length; i++) {
    const x = rest[i * 2]
    const y = rest[i * 2 + 1]
    const b = bodyAt(x, y)
    let X = x + b[0]
    let Y = y + b[1]
    const wh = 1 - smooth(545, 680, y)
    if (wh > 0) {
      const ddx = x + shiftX - CX
      const ddy = y + shiftY - NECK
      X = X * (1 - wh) + (CX + ddx * cr - ddy * sr + neck[0]) * wh
      Y = Y * (1 - wh) + (NECK + ddx * sr + ddy * cr + neck[1]) * wh
    }
    X += hx * hair[i]
    if (y < 850 && (pose.lookX || pose.lookY)) {
      const ang = (pose.lookX * 0.8 * Math.PI) / 180
      const c = Math.cos(ang)
      const s = Math.sin(ang)
      const rx = X - CX
      const ry = Y - 850
      X = CX + rx * c - ry * s
      Y = 850 + rx * s + ry * c
      Y -= pose.lookY * 2 * Math.min(1, (850 - y) / 340)
    }
    out[i * 2] = X
    out[i * 2 + 1] = Y
  }
  return out
}

describe('face25d body mesh', () => {
  it('moves the watermelon character the way the hand-tuned player does', () => {
    const mesh = createBodyMesh(1024, 1024)
    mesh.hair.set(watermelon.hairWeights!)
    const motion = new MotionState(7)
    const out = new Float32Array(mesh.rest.length)
    let worst = 0
    for (let frame = 0; frame < 600; frame++) {
      const { pose } = motion.step(1 / 60, frame % 90 < 45 ? 0.8 : 0)
      if (frame % 50) continue
      const posed = { ...pose, lookX: Math.sin(frame) * 0.9, lookY: Math.cos(frame) * 0.7 }
      deform(mesh, watermelon.body, posed, out)
      const ref = referenceDeform(mesh.rest, mesh.hair, posed)
      for (let i = 0; i < out.length; i++) worst = Math.max(worst, Math.abs(out[i] - ref[i]))
    }
    expect(worst).toBeLessThan(1.5)
  })
})

function eyeImage(): { image: Pixels; shape: EyeShape } {
  const width = 80
  const height = 60
  const data = new Uint8ClampedArray(width * height * 4)
  const iris = { cx: 40, cy: 30, rx: 9, ry: 11 }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      const inIris = Math.hypot((x + 0.5 - iris.cx) / iris.rx, (y + 0.5 - iris.cy) / iris.ry) < 1
      const v = inIris ? 30 : 240
      data.set([v, v, inIris ? 160 : 240, 255], o)
    }
  }
  const opening = Array.from({ length: 24 }, (_, i) => {
    const a = (i / 24) * Math.PI * 2
    return { x: 40 + Math.cos(a) * 26, y: 30 + Math.sin(a) * 14 }
  })
  return { image: { width, height, data }, shape: { opening, iris } }
}

describe('face25d eyes', () => {
  it('leaves no dark ring where the iris was after it moves', () => {
    const { image, shape } = eyeImage()
    const reach = { x: 10, y: 4 }
    const eye = buildEyeLayers(image, shape, reach)
    const region: Pixels = { width: eye.w, height: eye.h, data: new Uint8ClampedArray(eye.w * eye.h * 4) }
    for (let y = 0; y < eye.h; y++) {
      for (let x = 0; x < eye.w; x++) {
        const from = ((eye.y0 + y) * image.width + eye.x0 + x) * 4
        region.data.set(image.data.subarray(from, from + 4), (y * eye.w + x) * 4)
      }
    }
    placeEye(region, eye, reach.x, 0)
    // The left edge of the old iris is now uncovered and must be eye white.
    for (let y = 26; y <= 34; y++) {
      for (let x = 31; x <= 38; x++) {
        const o = ((y - eye.y0) * eye.w + (x - eye.x0)) * 4
        expect(region.data[o]).toBeGreaterThan(200)
      }
    }
    // And the iris is now drawn ten pixels to the right.
    const o = ((30 - eye.y0) * eye.w + (50 - eye.x0)) * 4
    expect(region.data[o]).toBeLessThan(60)
  })
})

describe('face25d mouth', () => {
  it('wipes a dark closed-mouth line with the skin below it', () => {
    const width = 60
    const height = 40
    const data = new Uint8ClampedArray(width * height * 4).fill(220)
    for (let x = 20; x <= 40; x++) data.set([90, 50, 50, 255], (20 * width + x) * 4)
    const image = { width, height, data }
    wipeMouth(image, { ...watermelon.mouth, left: { x: 20, y: 20 }, right: { x: 40, y: 20 } })
    for (let x = 20; x <= 40; x++) expect(image.data[(20 * width + x) * 4]).toBeGreaterThan(200)
  })
})

describe('face25d rig derivation', () => {
  it('recovers the tuned watermelon numbers from its eyes and mouth', () => {
    const rig = deriveRig(
      { eyes: [watermelon.eyes[0], watermelon.eyes[1]], mouth: watermelon.mouth },
      1024,
      1024,
    )
    expect(rig.eyeReach.x).toBeCloseTo(7.5, 0)
    expect(rig.eyeReach.y).toBeCloseTo(5.6, 0)
    expect(rig.mouth.range.w[0]).toBeCloseTo(8, 0)
    expect(rig.mouth.range.w[1]).toBeCloseTo(18, 0)
    expect(rig.mouth.range.h[1]).toBeCloseTo(27, 0)
    expect(Math.abs(rig.body.neckY - 548)).toBeLessThan(2)
    expect(Math.abs(rig.body.faceScale - 230)).toBeLessThan(2)
    expect(Math.abs(rig.brows[0].cy - 382)).toBeLessThan(2)
  })
})
