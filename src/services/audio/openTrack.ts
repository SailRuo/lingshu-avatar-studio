import { levelTrack, sampleTrack, shapeTrack, SILENCE_FLOOR } from './speechDrive'

export { shapeTrack }

const FPS = 100
/**
 * Frames the mouth leads the sound by. Kept at zero: the players already
 * sample the track at the output delay, and any extra lead shows up as a mouth
 * moving before the voice is heard.
 */
const LEAD = 0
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
    // The playback position ran past the audio that has arrived: the graph is
    // silent, so the mouth closes instead of holding the last syllable open.
    if (i > n + 2) return 0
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
    // Breath or room tone at the head of a stream must not open the mouth, even
    // though it is the loudest thing received so far.
    if (value < SILENCE_FLOOR) {
      this.level.push(0)
      return
    }
    const ref = this.ref || this.max
    if (!ref) {
      this.level.push(0)
      return
    }
    const gate = Math.max(ref * 0.1, SILENCE_FLOOR)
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

/**
 * Streaming vowel-shape companion to `StreamingOpenTrack`, returning -1 (rounded)
 * to +1 (spread) per 100 Hz frame from low vs bright voiced energy.
 */
export class StreamingShapeTrack {
  private readonly hop: number
  private readonly lpLow: number
  private readonly hpLow: number
  private readonly lpHigh: number
  private readonly hpHigh: number
  private l1 = 0
  private l2 = 0
  private h1 = 0
  private h2 = 0
  private sumLow = 0
  private sumHigh = 0
  private prevLow = -1
  private prevHigh = -1
  private filled = 0
  private frames: number[] = []
  private smooth = 0
  private done = false

  constructor(sampleRate: number) {
    this.hop = Math.max(1, Math.round(sampleRate / FPS))
    this.lpLow = 1 - Math.exp((-2 * Math.PI * 650) / sampleRate)
    this.hpLow = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate)
    this.lpHigh = 1 - Math.exp((-2 * Math.PI * 3000) / sampleRate)
    this.hpHigh = 1 - Math.exp((-2 * Math.PI * 850) / sampleRate)
  }

  push(samples: Float32Array): void {
    if (this.done) return
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i] ?? 0
      this.l1 += (s - this.l1) * this.lpLow
      this.l2 += (this.l1 - this.l2) * this.hpLow
      const vl = this.l1 - this.l2
      this.h1 += (s - this.h1) * this.lpHigh
      this.h2 += (this.h1 - this.h2) * this.hpHigh
      const vh = this.h1 - this.h2
      this.sumLow += vl * vl
      this.sumHigh += vh * vh
      this.filled += 1
      if (this.filled === this.hop) this.closeFrame()
    }
  }

  finish(): void {
    if (this.done) return
    if (this.filled) this.closeFrame()
    if (this.prevLow >= 0) this.pushFrame(this.prevLow, 0, this.prevHigh, 0)
    this.prevLow = -1
    this.prevHigh = -1
    this.done = true
  }

  at(seconds: number): number {
    if (seconds < 0 || !this.frames.length) return 0
    const f = seconds * FPS + LEAD
    const i = Math.floor(f)
    if (i >= this.frames.length) return 0
    const k = f - i
    const a = this.frames[i] ?? 0
    const b = this.frames[Math.min(this.frames.length - 1, i + 1)] ?? a
    return a + (b - a) * k
  }

  private closeFrame(): void {
    if (this.prevLow >= 0) this.pushFrame(this.prevLow, this.sumLow, this.prevHigh, this.sumHigh)
    this.prevLow = this.sumLow
    this.prevHigh = this.sumHigh
    this.sumLow = 0
    this.sumHigh = 0
    this.filled = 0
  }

  private pushFrame(lowA: number, lowB: number, highA: number, highB: number): void {
    const lowRms = Math.sqrt((lowA + lowB) / (2 * this.hop))
    const highRms = Math.sqrt((highA + highB) / (2 * this.hop))
    const total = lowRms + highRms
    const raw =
      total < SILENCE_FLOOR
        ? 0
        : Math.min(1, Math.max(-1, ((highRms - lowRms * 0.72) / (highRms + lowRms * 0.72 + 1e-6)) * 1.9))
    this.smooth += (raw - this.smooth) * 0.32
    this.frames.push(this.smooth)
  }
}

export { sampleTrack }
