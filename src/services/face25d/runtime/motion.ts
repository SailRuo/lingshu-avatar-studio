import { clamp, fbm, makeRandom, smooth, spring, type Spring } from '../math'
import type { Pose } from './bodyMesh'

/**
 * Everything that moves on its own: breathing, the head drifting and nodding
 * with the voice, the hair lagging behind the head, the eyes following the
 * pointer, and blinking. Pure state; the caller feeds time and mouth openness.
 */
export class MotionState {
  private random: () => number
  private t = 0
  private head = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, z: { x: 0, v: 0 } }
  private bodyYaw = 0
  private bodyRoll = 0
  private breathPhase = 0.15
  private breathPeriod = 3.6
  private act = 0
  private armed = true
  private valley = 0
  private peak = 0
  private quiet = 10
  private sinceNod = 10
  private nod: Spring = { x: 0, v: 0 }
  private dirX = 0
  private aimX = 0
  private phase = [1.1, 2.3, 0.6]
  private hairX = 0
  private hairV = 0
  private lastCrown = 0
  private blinkUntil = 0
  private nextBlink = 0.9
  private lookX = 0
  private lookY = 0
  private lookAimX = 0
  private lookAimY = 0
  private shy = 0

  constructor(seed = 12345) {
    this.random = makeRandom(seed)
  }

  /** Where the eyes and upper body turn to, each axis -1..1 (y up). */
  setLookTarget(x: number, y: number): void {
    this.lookAimX = clamp(x, -1, 1)
    this.lookAimY = clamp(y, -1, 1)
  }

  blinkNow(): void {
    this.blinkUntil = this.t + 0.13
  }

  /** Shyness 0..1: the gaze drops and turns aside, the head tilts, blinks come sooner, nods shrink. */
  setShy(value: number): void {
    this.shy = clamp(value, 0, 1)
  }

  /** A quick turn of the head, so the hair swings and its weights can be judged. */
  shake(): void {
    this.head.x.v += 90
    this.hairV -= 110
  }

  /** Call when a new utterance starts, so the first syllable nods. */
  resetTalk(): void {
    this.act = 0
    this.armed = true
    this.valley = 0
    this.peak = 0
    this.quiet = 10
    this.sinceNod = 10
  }

  step(dt: number, open: number): { pose: Pose; eyesClosed: boolean } {
    dt = clamp(dt, 0, 0.05)
    this.t += dt
    const t = this.t
    const follow = Math.min(1, dt * 14)
    const { shy } = this
    const aimX = clamp(this.lookAimX * (1 - 0.5 * shy) - 0.45 * shy, -1, 1)
    const aimY = clamp(this.lookAimY * (1 - 0.5 * shy) - 0.7 * shy, -1, 1)
    this.lookX += (aimX - this.lookX) * follow
    this.lookY += (aimY - this.lookY) * follow
    if (t > this.nextBlink) {
      this.blinkUntil = t + 0.13
      this.nextBlink += (2.8 + this.random() * 0.9) * (1 - 0.3 * shy)
    }
    const eyesClosed = t < this.blinkUntil
    const br = this.breathOf(dt)
    const talk = this.talkOf(open, dt, t)
    const calm = 1 - 0.5 * shy
    const tx = clamp(fbm(t * 0.17, 2) * 6 + talk.angleX * calm, -8, 8)
    const ty = clamp(fbm(t * 0.13, 3) * 3 + talk.angleY * calm, -9, 6)
    const tz = clamp(fbm(t * 0.11, 4) * 5 + talk.angleZ * calm + 4 * shy, -6, 8)
    const { head } = this
    spring(head.x, tx, 55, 0.72, dt)
    spring(head.y, ty, 55, 0.72, dt)
    spring(head.z, tz, 45, 0.75, dt)
    this.bodyYaw += (head.x.x * 0.35 - this.bodyYaw) * Math.min(1, dt * 5)
    this.bodyRoll += (head.z.x * 0.3 - this.bodyRoll) * Math.min(1, dt * 5)
    const crown = head.x.x * 1.6
    const ax = dt > 0 ? (crown - this.lastCrown) / dt : 0
    this.lastCrown = crown
    this.hairV += (-26 * this.hairX - 5.2 * this.hairV - ax * 0.045) * dt
    this.hairX = clamp(this.hairX + this.hairV * dt, -18, 18)
    return {
      pose: {
        ax: head.x.x,
        ay: head.y.x,
        az: head.z.x,
        breath: br,
        bodyYaw: this.bodyYaw,
        bodyRoll: this.bodyRoll,
        hairX: this.hairX,
        t,
        lookX: this.lookX,
        lookY: this.lookY,
      },
      eyesClosed,
    }
  }

  private breathOf(dt: number): number {
    this.breathPhase += dt / this.breathPeriod
    if (this.breathPhase >= 1) {
      this.breathPhase -= 1
      this.breathPeriod = 3.2 + this.random() * 1.4
    }
    const x = this.breathPhase
    if (x < 0.4) return smooth(0, 0.4, x)
    if (x < 0.88) return 1 - smooth(0.4, 0.88, x)
    return 0
  }

  private talkOf(level: number, dt: number, t: number) {
    this.quiet += dt
    this.sinceNod += dt
    if (level > 0.2) this.quiet = 0
    const talking = this.quiet < 0.35
    this.act += ((talking ? 1 : 0) - this.act) * Math.min(1, dt * (talking ? 6 : 1.2))
    if (!this.armed) {
      this.peak = Math.max(this.peak, level)
      if (level < this.peak - 0.15) {
        this.armed = true
        this.valley = level
      }
    } else {
      this.valley = Math.min(this.valley, level)
      if (level - this.valley > 0.25 && level > 0.35) {
        this.armed = false
        this.peak = level
        if (this.act < 0.3) this.aimX = (this.random() * 2 - 1) * 6
        if (this.sinceNod > 0.32 && (this.act < 0.3 || this.random() < 0.5)) {
          this.nod.v -= this.act < 0.3 ? 110 : 60 + this.random() * 50
          this.sinceNod = 0
        }
      }
    }
    this.nod.v += (-150 * this.nod.x - 14 * this.nod.v) * dt
    this.nod.x += this.nod.v * dt
    this.dirX += ((talking ? this.aimX : 0) - this.dirX) * Math.min(1, dt * (talking ? 3 : 0.45))
    const { act, phase } = this
    const driftX = (Math.sin(t * 0.9 + phase[0]) * 0.6 + Math.sin(t * 1.7 + phase[1]) * 0.4) * 5 * act
    const driftZ = (Math.sin(t * 0.7 + phase[2]) * 0.6 + Math.sin(t * 1.3 + phase[0]) * 0.4) * 3.5 * act
    return { angleX: this.dirX + driftX, angleY: this.nod.x, angleZ: driftZ }
  }
}
