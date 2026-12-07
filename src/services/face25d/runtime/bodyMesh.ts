import { clamp, smooth } from '../math'
import type { BodySpec } from '../types'

export const MESH_COLS = 40
export const MESH_ROWS = 46

export interface BodyMesh {
  cols: number
  rows: number
  width: number
  height: number
  rest: Float32Array
  uv: Float32Array
  indices: Uint16Array
  /** Per-vertex hair sway weight, 0..1. */
  hair: Float32Array
}

export interface Pose {
  /** Head yaw, pitch and roll, in the units the motion springs use. */
  ax: number
  ay: number
  az: number
  breath: number
  bodyYaw: number
  bodyRoll: number
  hairX: number
  t: number
  lookX: number
  lookY: number
  /** 1 = full idle wander; softer while the pointer steers, never fully off. */
  idle: number
  /** Brow lift 0..~0.7 from gaze, pointer speed and arrival flash. */
  brow: number
}

export const REST_POSE: Pose = {
  ax: 0,
  ay: 0,
  az: 0,
  breath: 0,
  bodyYaw: 0,
  bodyRoll: 0,
  hairX: 0,
  t: 0,
  lookX: 0,
  lookY: 0,
  idle: 1,
  brow: 0,
}

/**
 * Every height below is measured from the neck, in head radii (`faceScale`)
 * near the head and in fractions of the neck-to-bottom span lower down.
 * Amplitudes were tuned on a head radius of 230 px and scale with it.
 */
const TUNED_SCALE = 230

export function createBodyMesh(width: number, height: number, cols = MESH_COLS, rows = MESH_ROWS): BodyMesh {
  const n = (cols + 1) * (rows + 1)
  const rest = new Float32Array(n * 2)
  const uv = new Float32Array(n * 2)
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const i = r * (cols + 1) + c
      const x = (c / cols) * width
      const y = (r / rows) * height
      rest[i * 2] = x
      rest[i * 2 + 1] = y
      uv[i * 2] = x / width
      uv[i * 2 + 1] = 1 - y / height
    }
  }
  const indices = new Uint16Array(cols * rows * 6)
  let k = 0
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c
      const b = a + 1
      const d = a + cols + 1
      const e = d + 1
      indices[k++] = a
      indices[k++] = d
      indices[k++] = b
      indices[k++] = b
      indices[k++] = d
      indices[k++] = e
    }
  }
  return { cols, rows, width, height, rest, uv, indices, hair: new Float32Array(n) }
}

/** Fills `mesh.hair` from a hair test, so loose hair below the crown sways and the crown stays put. */
export function setHairWeights(
  mesh: BodyMesh,
  body: BodySpec,
  isHair: (x: number, y: number, vertex: number) => boolean,
): void {
  const { centerX: CX, neckY: N, faceScale: s } = body
  const L = body.bottomY - N
  const { cols, rows, rest, hair } = mesh
  for (let i = 0; i < hair.length; i++) {
    const x = rest[i * 2]
    const y = rest[i * 2 + 1]
    let w = 0
    const side = Math.abs(x - CX)
    if (y < N + 0.68 * L && !(side < 0.76 * s && y > N + 0.36 * s) && isHair(x, y, i)) {
      const u = (x - CX) / (1.09 * s)
      const v = (y - (N - 0.64 * s)) / (1.13 * s)
      const outside = Math.max(0, Math.hypot(u, v) - 0.45)
      w = Math.min(1, outside * 1.5) * smooth(N - 0.21 * s, N + 0.92 * s, y)
    }
    hair[i] = w
  }
  const next = new Float32Array(hair.length)
  for (let pass = 0; pass < 2; pass++) {
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        let sum = 0
        let n = 0
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const cc = c + dx
            const rr = r + dy
            if (cc < 0 || rr < 0 || cc > cols || rr > rows) continue
            sum += hair[rr * (cols + 1) + cc]
            n++
          }
        }
        next[r * (cols + 1) + c] = sum / n
      }
    }
    hair.set(next)
  }
}

export function bodyAt(body: BodySpec, x: number, y: number, pose: Pose): [number, number] {
  const { centerX: CX, neckY: N, bottomY: B, faceScale: s } = body
  const L = B - N
  const k = s / TUNED_SCALE
  const lift = 1 - smooth(N + 0.59 * L, N + 0.93 * L, y)
  const shoulder = smooth(N - 0.08 * s, N + 0.23 * s, y) * (1 - smooth(N + 0.49 * s, N + 0.92 * s, y))
  let dx = (x - CX) * 0.015 * pose.breath * shoulder
  let dy = -pose.breath * 4 * k * lift
  const span = 1.3 * s
  const yawB = pose.bodyYaw / 30
  const u = clamp((x - CX) / span, -1.4, 1.4)
  dx += yawB * span * 0.08 * Math.pow(Math.max(lift, 0.001), 1.1) * (1 - 0.16 * u * u)
  const rollB = ((pose.bodyRoll * Math.PI) / 180) * lift * 0.55
  if (rollB) {
    const py = B - 0.05 * L
    const rx = x - CX
    const ry = y - py
    const c = Math.cos(rollB)
    const sn = Math.sin(rollB)
    dx += rx * (c - 1) - ry * sn
    dy += rx * sn + ry * (c - 1)
  }
  return [dx, dy]
}

/**
 * The 2.5D turn applied inside the rigid head transform.
 *
 * A flat picture that only slides sideways reads as a floating cut-out. Turning
 * narrows the head a little and swings the middle of the face (`leadX`) further
 * than the outline, so the far cheek closes and the face aims at the pointer.
 * A nod compresses the head vertically and lifts the face against the crown.
 * Both `sy` and `sp` are the sines of the yaw and pitch the motion produces.
 */
export function headWarp(body: BodySpec, sy: number, sp: number, x: number, y: number): [number, number] {
  const { centerX: CX, neckY: N, faceScale: s } = body
  const faceY = N - 0.36 * s
  const u = (x - CX) / (0.95 * s)
  const v = (y - faceY) / (0.72 * s)
  const leadX = Math.max(0, 1 - Math.min(1, u * u))
  const leadY = Math.max(0, 1 - Math.min(1, v * v))
  const X = CX + (x - CX) * (1 - 0.25 * Math.abs(sy)) + 0.22 * s * sy * leadX
  const Y = faceY + (y - faceY) * (1 - 0.15 * Math.abs(sp)) - 0.15 * s * sp * leadY
  return [X, Y]
}

/** Writes the posed vertex positions into `out`. */
export function deform(mesh: BodyMesh, body: BodySpec, pose: Pose, out: Float32Array): void {
  const { centerX: CX, neckY: N, bottomY: B, faceScale: s } = body
  const L = B - N
  const k = s / TUNED_SCALE
  const neck = bodyAt(body, CX, N, pose)
  const yaw = (pose.ax / 30) * 0.22
  const py = pose.ay / 30
  const pitch = py * (1 - 0.25 * py * py) * 0.34
  const roll = ((pose.az * Math.PI) / 180) * 0.9
  const sy = Math.sin(yaw)
  const sp = Math.sin(pitch)
  const cr = Math.cos(roll)
  const sr = Math.sin(roll)
  // One shift for the whole face, so the mouth stays on the nose when the head moves.
  const shiftX = 0.7 * sy * s
  const shiftY = -0.08 * sp * 0.913 * s
  const wind = (Math.sin(pose.t * 1.15) * 11 + Math.sin(pose.t * 2.35 + 0.6) * 4) * pose.idle
  const hx = (pose.hairX + wind) * k
  const headTop = N - 0.01 * s
  const headBottom = N + 0.57 * s
  const waist = N + 0.63 * L
  const leanSpan = 1.48 * s
  const ang = (pose.lookX * 0.8 * Math.PI) / 180
  const lc = Math.cos(ang)
  const ls = Math.sin(ang)
  const { rest, hair } = mesh
  for (let i = 0; i < hair.length; i++) {
    const x = rest[i * 2]
    const y = rest[i * 2 + 1]
    const b = bodyAt(body, x, y, pose)
    let X = x + b[0]
    let Y = y + b[1]
    const wh = 1 - smooth(headTop, headBottom, y)
    if (wh > 0) {
      const ddx = x + shiftX - CX
      const ddy = y + shiftY - N
      const rigidX = CX + ddx * cr - ddy * sr
      const rigidY = N + ddx * sr + ddy * cr
      const [hx0, hy0] = headWarp(body, sy, sp, rigidX, rigidY)
      X = X * (1 - wh) + (hx0 + neck[0]) * wh
      Y = Y * (1 - wh) + (hy0 + neck[1]) * wh
    }
    X += hx * hair[i]
    // Lean from the waist up: the head travels a little farther than the chest, the skirt stays.
    if (y < waist && (pose.lookX || pose.lookY)) {
      const rx = X - CX
      const ry = Y - waist
      X = CX + rx * lc - ry * ls
      Y = waist + rx * ls + ry * lc
      Y -= pose.lookY * 2 * k * Math.min(1, (waist - y) / leanSpan)
    }
    out[i * 2] = X
    out[i * 2 + 1] = Y
  }
}
