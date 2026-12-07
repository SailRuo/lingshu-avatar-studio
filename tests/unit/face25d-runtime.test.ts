import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createBodyMesh, deform, headWarp, type Pose } from '../../src/services/face25d/runtime/bodyMesh'
import { buildEyeLayers, placeEye } from '../../src/services/face25d/runtime/eyes'
import { analyzeMouthStyle, wipeMouth } from '../../src/services/face25d/runtime/mouth'
import { MotionState } from '../../src/services/face25d/runtime/motion'
import { deriveRig, parseFaceRig } from '../../src/services/face25d/rig'
import type { EyeShape, Pixels } from '../../src/services/face25d/types'

const watermelon = parseFaceRig(JSON.parse(readFileSync('public/watermelon/rig.json', 'utf8')))

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Hand-tuned watermelon deform constants, as the reference for bodyMesh. */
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
  it('moves the body, lean and hair the way the hand-tuned player does', () => {
    const mesh = createBodyMesh(1024, 1024)
    mesh.hair.set(watermelon.hairWeights!)
    const motion = new MotionState(7)
    const out = new Float32Array(mesh.rest.length)
    // The head now also warps towards the pointer, so it is compared separately
    // against headWarp below; everything below the head blend must stay identical.
    const headBottom = watermelon.body.neckY + 0.6 * watermelon.body.faceScale
    let worst = 0
    for (let frame = 0; frame < 600; frame++) {
      const { pose } = motion.step(1 / 60, frame % 90 < 45 ? 0.8 : 0)
      if (frame % 50) continue
      const posed = { ...pose, lookX: Math.sin(frame) * 0.9, lookY: Math.cos(frame) * 0.7 }
      deform(mesh, watermelon.body, posed, out)
      const ref = referenceDeform(mesh.rest, mesh.hair, posed)
      for (let v = 0; v < mesh.rest.length / 2; v++) {
        if (mesh.rest[v * 2 + 1] < headBottom) continue
        worst = Math.max(worst, Math.abs(out[v * 2] - ref[v * 2]), Math.abs(out[v * 2 + 1] - ref[v * 2 + 1]))
      }
    }
    expect(worst).toBeLessThan(1.5)
  })

  it('leaves the head untouched when the head is still', () => {
    const body = watermelon.body
    const [x, y] = headWarp(body, 0, 0, body.centerX + 40, body.neckY - 90)
    expect(x).toBeCloseTo(body.centerX + 40, 6)
    expect(y).toBeCloseTo(body.neckY - 90, 6)
  })

  it('swings the middle of the face further than the outline when it turns', () => {
    const body = watermelon.body
    const s = body.faceScale
    const cy = body.neckY - 0.36 * s
    const centre = headWarp(body, 0.1, 0, body.centerX, cy)[0]
    const edge = headWarp(body, 0.1, 0, body.centerX + 0.9 * s, cy)[0]
    const edgeStill = headWarp(body, 0, 0, body.centerX + 0.9 * s, cy)[0]
    expect(centre - body.centerX).toBeGreaterThan(1)
    // The far outline closes in instead of travelling with the face.
    expect(edge).toBeLessThan(edgeStill)
  })

  it('lifts the face on a nod while the crown stays behind', () => {
    const body = watermelon.body
    const s = body.faceScale
    const faceY = body.neckY - 0.36 * s
    const face = headWarp(body, 0, 0.15, body.centerX, faceY)[1]
    const crownStill = headWarp(body, 0, 0, body.centerX, faceY - 0.72 * s)[1]
    const crown = headWarp(body, 0, 0.15, body.centerX, faceY - 0.72 * s)[1]
    expect(face).toBeLessThan(faceY)
    expect(crown).toBeGreaterThan(crownStill)
  })
  it('softens idle wander while the pointer steers, without killing breath', () => {
    const motion = new MotionState(3)
    let idle = 1
    for (let i = 0; i < 40; i++) {
      motion.setLookTarget(Math.sin(i / 5), 0)
      idle = motion.step(1 / 60, 0).pose.idle
    }
    expect(idle).toBeGreaterThan(0.4)
    expect(idle).toBeLessThan(0.7)
    motion.pointerLeft()
    // Hold keeps attention ~2.2 s; idle returns after look-back.
    for (let i = 0; i < 200; i++) idle = motion.step(1 / 60, 0).pose.idle
    expect(idle).toBeGreaterThan(0.9)
  })

  it('eyes lead the head on a fast pointer move', () => {
    const motion = new MotionState(9)
    for (let i = 0; i < 30; i++) motion.step(1 / 60, 0)
    motion.setLookTarget(0.9, 0.6)
    let eyeLead = 0
    for (let i = 0; i < 8; i++) {
      const { pose } = motion.step(1 / 60, 0)
      eyeLead = Math.max(eyeLead, Math.abs(pose.lookX) - Math.abs(pose.ax) / 15)
    }
    expect(eyeLead).toBeGreaterThan(0.15)
  })

  it('holds the last aim after the pointer leaves, then looks back with a nod', () => {
    const motion = new MotionState(11)
    for (let i = 0; i < 20; i++) {
      motion.setLookTarget(0.85, 0.2)
      motion.step(1 / 60, 0)
    }
    motion.pointerLeft()
    let held = 0
    for (let i = 0; i < 60; i++) held = Math.max(held, Math.abs(motion.step(1 / 60, 0).pose.lookX))
    expect(held).toBeGreaterThan(0.4)
    let nod = 0
    let lookX = 1
    for (let i = 0; i < 120; i++) {
      const { pose } = motion.step(1 / 60, 0)
      lookX = pose.lookX
      // Look-back nod dips pitch (ay) briefly below the idle wander floor.
      nod = Math.min(nod, pose.ay)
    }
    expect(Math.abs(lookX)).toBeLessThan(0.25)
    expect(nod).toBeLessThan(-0.4)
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

  it('fills the gap with eye white, not the brown skin beside the eye', () => {
    const width = 80
    const height = 60
    const data = new Uint8ClampedArray(width * height * 4)
    const iris = { cx: 40, cy: 30, rx: 10, ry: 12 }
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4
        const d = Math.hypot((x + 0.5 - iris.cx) / iris.rx, (y + 0.5 - iris.cy) / iris.ry)
        // White only in a thin ring. Outside that the opening is brown skin.
        const v = d < 1 ? [40, 30, 28] : d < 1.15 ? [236, 236, 240] : [190, 140, 110]
        data.set([...v, 255], o)
      }
    }
    const opening = Array.from({ length: 24 }, (_, i) => {
      const a = (i / 24) * Math.PI * 2
      return { x: 40 + Math.cos(a) * 22, y: 30 + Math.sin(a) * 20 }
    })
    const eye = buildEyeLayers({ width, height, data }, { opening, iris }, { x: 6, y: 4 })
    const region: Pixels = { width: eye.w, height: eye.h, data: new Uint8ClampedArray(eye.w * eye.h * 4) }
    for (let y = 0; y < eye.h; y++) {
      for (let x = 0; x < eye.w; x++) {
        const from = ((eye.y0 + y) * width + eye.x0 + x) * 4
        region.data.set(data.subarray(from, from + 4), (y * eye.w + x) * 4)
      }
    }
    placeEye(region, eye, 6, 0)
    const gap = ((30 - eye.y0) * eye.w + (32 - eye.x0)) * 4
    expect(region.data[gap]).toBeGreaterThan(210)
    expect(region.data[gap + 2] - region.data[gap]).toBeGreaterThan(-30)
  })

  it('lowers the upper lash cleanly without a detached skin gap when drop > 0', () => {
    const width = 80
    const height = 60
    const data = new Uint8ClampedArray(width * height * 4)
    const iris = { cx: 40, cy: 32, rx: 9, ry: 11 }
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4
        if (y >= 12 && y <= 17) data.set([25, 20, 22, 255], o)
        else if (Math.hypot((x + 0.5 - iris.cx) / iris.rx, (y + 0.5 - iris.cy) / iris.ry) < 1) data.set([30, 60, 160, 255], o)
        else if (y < 12) data.set([245, 215, 200, 255], o)
        else data.set([242, 242, 246, 255], o)
      }
    }
    const opening = Array.from({ length: 24 }, (_, i) => {
      const a = (i / 24) * Math.PI * 2
      return { x: 40 + Math.cos(a) * 24, y: 31 + Math.sin(a) * 14 }
    })
    const eye = buildEyeLayers({ width, height, data }, { opening, iris }, { x: 6, y: 4 })
    const region: Pixels = { width: eye.w, height: eye.h, data: new Uint8ClampedArray(eye.w * eye.h * 4) }
    for (let y = 0; y < eye.h; y++) {
      for (let x = 0; x < eye.w; x++) {
        const from = ((eye.y0 + y) * width + eye.x0 + x) * 4
        region.data.set(data.subarray(from, from + 4), (y * eye.w + x) * 4)
      }
    }
    placeEye(region, eye, 0, 0, 0.14)
    // Top of opening at x=40 should remain dark lash, not turn bright cheek skin.
    const topOpening = ((18 - eye.y0) * eye.w + (40 - eye.x0)) * 4
    expect(region.data[topOpening]).toBeLessThan(80)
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

  it('wipes painted lower-lip colour while keeping upper lip intact', () => {
    const width = 120
    const height = 100
    const data = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4
        // Skin [230, 200, 185], rosy upper lip y=43..48, dark seam y=50, rosy lower lip y=52..62
        if (x >= 35 && x <= 85 && y >= 43 && y <= 48) data.set([205, 130, 125, 255], o)
        else if (x >= 35 && x <= 85 && y === 50) data.set([80, 42, 42, 255], o)
        else if (x >= 35 && x <= 85 && y >= 52 && y <= 62) data.set([205, 130, 125, 255], o)
        else data.set([230, 200, 185, 255], o)
      }
    }
    const image = { width, height, data }
    const mouth = { ...watermelon.mouth, left: { x: 35, y: 50 }, right: { x: 85, y: 50 } }
    const style = analyzeMouthStyle(image, mouth)
    expect(style.lipPresence).toBeGreaterThan(0.5)
    wipeMouth(image, mouth)
    // Dark seam and lower lip are wiped toward skin; upper lip above stays rosy.
    expect(image.data[(50 * width + 60) * 4 + 1]).toBeGreaterThan(175)
    expect(image.data[(56 * width + 60) * 4 + 1]).toBeGreaterThan(175)
    expect(image.data[(44 * width + 60) * 4 + 1]).toBeLessThan(150)
  })
})

describe('face25d rig derivation', () => {
  it('recovers the tuned watermelon numbers from its eyes and mouth', () => {
    const rig = deriveRig(
      {
        eyes: [watermelon.eyes[0], watermelon.eyes[1]],
        brows: [watermelon.brows[0], watermelon.brows[1]] as [typeof watermelon.brows[0], typeof watermelon.brows[1]],
        mouth: watermelon.mouth,
      },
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
    // Brows sit on the bangs, not in the empty strip above the lids.
    expect(Math.abs(rig.brows[0].cy - 355)).toBeLessThan(2)
  })
})
