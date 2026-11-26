import { levelTrack, sampleTrack } from './speechDrive'

const FPS = 100
/** Frames the mouth leads the sound by. */
const LEAD = 3
/** Half-width of the local-contrast window, in frames; matches `levelTrack`. */
const SPAN = 10
/** How often the loud-end reference is re-measured, in frames. */
const REF_EVERY = 10

/**
 * How open the mouth is, 100 times a second, from the sound alone: voice band
 * loudness, normalised to the loud end of the clip, with a little local
 * contrast so syllables close between them.
 */
export function openTrack(samples: Float32Array, sampleRate: number): Float32Array {
  const level = levelTrack(samples, sampleRate)
  return Float32Array.from({ length: level.length }, (_, i) => level[i + LEAD] ?? 0)
}

/**
 * `openTrack` for sound that arrives in chunks. Each sample is filtered once;
 * the loud-end reference is what has been heard so far, so a frame never
 * changes after it is settled. Frames whose contrast window is not complete
 * yet are estimated the way the end of a whole clip is.
 */
export class StreamingOpenTrack {
  private readonly hop: number
  private readonly low: number
  private readonly high: number
  private lowState = 0
  private highState = 0
  private frameSum = 0
  private prevSum = -1
  private filled = 0
  private raw: number[] = []
  private max = 0
  private ref = 0
  private level: number[] = []
  private settled: number[] = []
  private smooth = 0
  private done = false

  constructor(sampleRate: number) {
    this.hop = Math.max(1, Math.round(sampleRate / FPS))
    this.low = 1 - Math.exp((-2 * Math.PI * 1500) / sampleRate)
    this.high = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate)
  }

  push(samples: Float32Array): void {
    if (this.done) return
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i] ?? 0
      this.lowState += (s - this.lowState) * this.low
      this.highState += (this.lowState - this.highState) * this.high
      const v = this.lowState - this.highState
      this.frameSum += v * v
      this.filled += 1
      if (this.filled === this.hop) this.closeFrame()
    }
    this.settle(false)
  }

  /** No more sound: the tail is settled the way a whole clip's end is. */
  finish(): void {
    if (this.done) return
    if (this.filled) this.closeFrame()
    if (this.prevSum >= 0) this.addRaw(Math.sqrt(this.prevSum / (2 * this.hop)))
    this.prevSum = -1
    this.done = true
    this.settle(true)
  }

  /** Mouth openness at `seconds` into the sound, 0..1. */
  at(seconds: number): number {
    if (seconds < 0 || !this.level.length) return 0
    const f = seconds * FPS + LEAD
    const i = Math.floor(f)
    const k = f - i
    const a = this.frame(i)
    const b = this.frame(i + 1)
    return a + (b - a) * k
  }

  private frame(i: number): number {
    if (i < this.settled.length) return this.settled[i] ?? 0
    const n = this.level.length
    if (this.done) return 0
    let smooth = this.smooth
    const last = Math.min(i, n - 1)
    for (let j = this.settled.length; j <= last; j += 1) smooth = this.step(j, n, smooth)
    return smooth
  }

  private closeFrame(): void {
    if (this.prevSum >= 0) this.addRaw(Math.sqrt((this.prevSum + this.frameSum) / (2 * this.hop)))
    this.prevSum = this.frameSum
    this.frameSum = 0
    this.filled = 0
  }

  private addRaw(value: number): void {
    this.raw.push(value)
    this.max = Math.max(this.max, value)
    if (this.raw.length % REF_EVERY === 1 || !this.ref) this.measureRef()
    const ref = this.ref || this.max
    if (!ref) {
      this.level.push(0)
      return
    }
    const gate = ref * 0.1
    const t = Math.min(1, Math.max(0, (value - gate) / Math.max(ref - gate, 1e-6)))
    this.level.push(Math.pow(t, 0.75))
  }

  private measureRef(): void {
    const floor = this.max * 0.05
    const voiced = this.raw.filter((v) => v > floor).sort((a, b) => a - b)
    this.ref = voiced[Math.floor(voiced.length * 0.9)] || this.max
  }

  private settle(all: boolean): void {
    const n = this.level.length
    while (this.settled.length < n && (all || this.settled.length + SPAN < n)) {
      this.smooth = this.step(this.settled.length, n, this.smooth)
      this.settled.push(this.smooth)
    }
  }

  private step(i: number, n: number, smooth: number): number {
    let avg = 0
    for (let j = i - SPAN; j <= i + SPAN; j += 1) avg += this.level[Math.min(n - 1, Math.max(0, j))] ?? 0
    avg /= SPAN * 2 + 1
    const level = this.level[i] ?? 0
    const opened = Math.min(1, Math.max(0, level * 0.6 + (level - avg) * 1.2))
    return smooth + (opened - smooth) * (opened > smooth ? 0.6 : 0.45)
  }
}

export { sampleTrack }
