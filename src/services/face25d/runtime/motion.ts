import { clamp, fbm, makeRandom, smooth, spring, type Spring } from '../math'
import type { Pose } from './bodyMesh'

/** Seconds the last aim is held after the pointer stops or leaves, before looking back. */
const HOLD = 2.2

/**
 * Everything that moves on its own: breathing, the head drifting and nodding
 * with the voice, the hair lagging behind the head, the eyes following the
 * pointer, and blinking. Pure state; the caller feeds time and mouth openness.
 *
 * Pointer follow is attend-style: the eyes lead (with saccades), the head
 * turns only a little, the brows react to speed and arrival, and idle breath
 * / wander keep running under the gaze. After the pointer rests or leaves,
 * attention holds for a beat, then looks back at the viewer with a small nod.
 */
export class MotionState {
  private random: () => number
  private t = 0
  private head = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, z: { x: 0, v: 0 } }
  private headAim = { x: 0, y: 0, z: 0 }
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
  private blinkStart = -10
  private blinkHold: number | null = null
  private nextBlink = 0.9
  private autoBlink = true
  /** Smoothed pointer aim in look units (-1..1). */
  private aimSmoothX = 0
  private aimSmoothY = 0
  /** Attention the head and eyes chase (pointer, or 0 when released). */
  private attX = 0
  private attY = 0
  /** Eye gaze after saccade jitter, then spring-followed into lookX/Y. */
  private gazeX = 0
  private gazeY = 0
  private lookX = 0
  private lookY = 0
  private slowGazeX = 0
  private slowGazeY = 0
  private jitterX = 0
  private jitterY = 0
  private nextSaccade = 0.8
  private noticeAt = -99
  private backAt = -99
  private engaged = false
  private engagedSince = 0
  private hasPointer = false
  private shy = 0
  /** When the pointer last asked for a new aim. */
  private pointerAt = Number.NEGATIVE_INFINITY
  /** 1 = full idle wander, lower while the pointer is steering (never zero). */
  private idle = 1

  constructor(seed = 12345) {
    this.random = makeRandom(seed)
  }

  /** When false, only blinkNow() closes the eyes — used before a closed-eye plate exists. */
  setAutoBlink(enabled: boolean): void {
    this.autoBlink = enabled
    if (!enabled) this.blinkStart = -10
  }

  /** Where the eyes and upper body turn to, each axis -1..1 (y up). */
  setLookTarget(x: number, y: number): void {
    const nx = clamp(x, -1, 1)
    const ny = clamp(y, -1, 1)
    if (!this.hasPointer && !this.engaged) this.noticeAt = this.t
    this.hasPointer = true
    this.pointerAt = this.t
    this.attX = nx
    this.attY = ny
  }

  /**
   * The pointer left the window. Attention stays on the last aim for HOLD
   * seconds after the last move, then looks back at the viewer with a nod.
   */
  pointerLeft(): void {
    this.hasPointer = false
  }

  blinkNow(): void {
    this.blinkHold = null
    this.blinkStart = this.t
  }

  /** 0..1 holds the eyes at that close. Null lets blinking run on its own. */
  setBlinkHold(value: number | null): void {
    this.blinkHold = value == null ? null : clamp(value, 0, 1)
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

  step(dt: number, open: number): { pose: Pose; eyesClosed: boolean; blink: number } {
    dt = clamp(dt, 0, 0.05)
    this.t += dt
    const t = this.t
    const { shy } = this

    // Hold the last aim for HOLD s after the last move (or after leaving), then look back.
    const wantEngage = Number.isFinite(this.pointerAt) && t - this.pointerAt < HOLD
    if (wantEngage !== this.engaged) {
      if (!wantEngage && t - this.engagedSince > 0.8) this.backAt = t
      this.engagedSince = t
      this.engaged = wantEngage
    }
    const chaseX = this.engaged ? this.attX : 0
    const chaseY = this.engaged ? this.attY : 0

    // Soften the pointer a little so a spring is not yanked by every pixel.
    const aimFollow = Math.min(1, dt * 14)
    this.aimSmoothX += (chaseX - this.aimSmoothX) * aimFollow
    this.aimSmoothY += (chaseY - this.aimSmoothY) * aimFollow

    const shyX = clamp(this.aimSmoothX * (1 - 0.5 * shy) - 0.45 * shy, -1, 1)
    const shyY = clamp(this.aimSmoothY * (1 - 0.5 * shy) - 0.7 * shy, -1, 1)

    // Saccades: eyes jump to a nearby target every 0.6–2.2 s instead of sliding.
    if (t > this.nextSaccade) {
      this.jitterX = (this.random() - 0.5) * 0.2
      this.jitterY = (this.random() - 0.5) * 0.16
      this.nextSaccade = t + 0.6 + this.random() * 1.6
    }
    // Attend caps: eyes take most of the travel; keep the iris inside the lids.
    const rawGx = clamp(shyX * 1.0 + this.jitterX, -0.78, 0.78)
    const rawGy = clamp(shyY * 0.8 + this.jitterY, -0.55, 0.55)
    this.gazeX = rawGx
    this.gazeY = rawGy
    // Eyes lead: chase the gaze faster than the head springs.
    const eyeFollow = Math.min(1, dt * 18)
    this.lookX += (this.gazeX - this.lookX) * eyeFollow
    this.lookY += (this.gazeY - this.lookY) * eyeFollow

    // A large, quick gaze shift blinks with it (people do this on big saccades).
    if (Math.hypot(this.lookX - this.slowGazeX, this.lookY - this.slowGazeY) > 0.5) {
      if (this.autoBlink && t - this.blinkStart > 1.2) this.nextBlink = Math.min(this.nextBlink, t)
      this.slowGazeX = this.lookX
      this.slowGazeY = this.lookY
    }
    this.slowGazeX += (this.lookX - this.slowGazeX) * Math.min(1, dt / 0.35)
    this.slowGazeY += (this.lookY - this.slowGazeY) * Math.min(1, dt / 0.35)

    // Close and open over a third of a second.
    const blinkLen = 0.34
    if (this.autoBlink && t > this.nextBlink && t > this.blinkStart + blinkLen) {
      this.blinkStart = t
      this.nextBlink = t + (2.8 + this.random() * 0.9) * (1 - 0.3 * shy)
    }
    const along = this.autoBlink || this.blinkStart >= 0 ? (t - this.blinkStart) / blinkLen : -1
    const animated = along > 0 && along < 1 ? (along < 0.5 ? smooth(0, 0.5, along) : 1 - smooth(0.5, 1, along)) : 0
    const blink = this.blinkHold == null ? animated : this.blinkHold
    const eyesClosed = blink > 0.65

    const br = this.breathOf(dt)
    const talk = this.talkOf(open, dt, t)
    const calm = 1 - 0.5 * shy
    // Soften wander while attention is held; full idle after look-back.
    const idleTarget = this.engaged ? 0.55 : 1
    this.idle += (idleTarget - this.idle) * Math.min(1, dt * 5)
    const drift = this.idle

    // Small chin lift on notice; small nod when looking back at the viewer.
    const attendNod =
      3 * env(t - this.noticeAt, 0.12, 0.15, 0.5) - 2.5 * env(t - this.backAt, 0.15, 0.1, 0.45)

    // Head turns little (attend); soft knee like LivLiv so full reach eases in instead of hitting a wall.
    const glanceX = shyX * 9
    const glanceY = shyY * 5
    const tx = knee(
      fbm(t * 0.17, 2) * 4 * drift + talk.angleX * calm + glanceX + this.lookX * 2,
      10,
      13,
    )
    const ty = knee(
      fbm(t * 0.13, 3) * 3 * drift + talk.angleY * calm + glanceY + this.lookY * 2 + attendNod,
      6,
      10,
    )
    const tz = knee(fbm(t * 0.11, 4) * 5 * drift + talk.angleZ * calm + shyX * 2 + 4 * shy, 8, 12)
    // Ease the spring targets so a step does not jolt the head.
    const ease = Math.min(1, dt / 0.12)
    this.headAim.x += (tx - this.headAim.x) * ease
    this.headAim.y += (ty - this.headAim.y) * ease
    this.headAim.z += (tz - this.headAim.z) * ease
    const { head } = this
    spring(head.x, this.headAim.x, 55, 0.72, dt)
    spring(head.y, this.headAim.y, 55, 0.72, dt)
    spring(head.z, this.headAim.z, 45, 0.75, dt)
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
        idle: this.idle,
        brow: 0,
      },
      eyesClosed,
      blink,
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

/** Envelope s seconds after an event: up over `a`, held `h`, down over `d`. */
function env(s: number, a: number, h: number, d: number): number {
  if (s < 0 || s > a + h + d) return 0
  if (s < a) return smooth(0, a, s)
  return 1 - smooth(a + h, a + h + d, s)
}

/** Soft limit: unchanged up to `k`, then eases toward `cap` (never past it). */
function knee(v: number, k: number, cap: number): number {
  const a = Math.abs(v)
  if (a <= k) return v
  return Math.sign(v) * (k + (cap - k) * Math.tanh((a - k) / (cap - k)))
}
