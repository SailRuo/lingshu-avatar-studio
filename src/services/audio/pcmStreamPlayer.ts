import { ensureAudioUnlocked, getAudioContext, heardTime } from './player'
import { StreamingOpenTrack, StreamingShapeTrack } from './openTrack'

/** First chunk is scheduled a moment ahead so the graph is already running. */
const PREBUFFER_SECONDS = 0.1

/**
 * Plays a PCM stream and keeps the mouth openness in sync with it.
 *
 * Chunks are scheduled back to back on the audio clock, so the playback
 * position is known exactly and the openness can be sampled from the same
 * timeline instead of guessing from wall-clock time.
 */
export class PcmStreamPlayer {
  private ctx: AudioContext | null = null
  private gain: GainNode | null = null
  private sources: AudioBufferSourceNode[] = []
  private startTime = 0
  private nextTime = 0
  private started = false
  private stopped = false
  private sampleRate = 24000
  private open: StreamingOpenTrack | null = null
  private shape: StreamingShapeTrack | null = null
  private endTimer: ReturnType<typeof setTimeout> | null = null
  private endResolve: (() => void) | null = null
  private endPromise: Promise<void> | null = null

  get isActive(): boolean {
    return this.started && !this.stopped
  }

  async prepare(): Promise<void> {
    const ctx = await ensureAudioUnlocked()
    this.ctx = ctx
    if (!this.gain) {
      const gain = ctx.createGain()
      gain.gain.value = 1
      gain.connect(ctx.destination)
      this.gain = gain
    }
    // Arm the player for a new stream: a previous `stop()` must not keep
    // dropping the incoming chunks.
    this.stopped = false
    this.started = false
    this.startTime = 0
    this.nextTime = 0
    this.open = null
    this.shape = null
  }

  /** Queue one PCM chunk (s16le mono) for playback and analysis. */
  append(pcm: Int16Array, sampleRate: number): void {
    if (this.stopped || !pcm.length) return
    const ctx = this.ctx ?? getAudioContext()
    this.ctx = ctx
    if (!this.gain) {
      const gain = ctx.createGain()
      gain.gain.value = 1
      gain.connect(ctx.destination)
      this.gain = gain
    }
    if (sampleRate > 0) this.sampleRate = sampleRate

    const samples = new Float32Array(pcm.length)
    for (let i = 0; i < pcm.length; i += 1) samples[i] = pcm[i] / 32768

    if (!this.started) {
      this.started = true
      this.startTime = ctx.currentTime + PREBUFFER_SECONDS
      this.nextTime = this.startTime
    } else if (this.nextTime < ctx.currentTime + 0.005) {
      // A chunk arrived after its slot had passed, so the graph fell silent and
      // this chunk plays immediately. Slide the mouth timeline with it; without
      // this the mouth keeps running ahead of the sound for the rest of the
      // utterance, which reads as "the mouth moves before the voice".
      const shift = ctx.currentTime + 0.005 - this.nextTime
      this.startTime += shift
      this.nextTime += shift
    }

    const buffer = ctx.createBuffer(1, samples.length, this.sampleRate)
    buffer.copyToChannel(samples, 0)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(this.gain)
    source.start(this.nextTime)
    this.sources.push(source)
    this.nextTime += buffer.duration

    if (!this.open) this.open = new StreamingOpenTrack(this.sampleRate)
    this.open.push(samples)
    if (!this.shape) this.shape = new StreamingShapeTrack(this.sampleRate)
    this.shape.push(samples)
    this.armEndTimer()
  }

  /** The stream is complete; the mouth closes on the last syllable instead of holding it. */
  finish(): void {
    this.open?.finish()
    this.shape?.finish()
  }

  /** How open the mouth is for the sound being heard, 0..1. */
  openness(): number {
    if (!this.started || this.stopped || !this.open) return 0
    const ctx = this.ctx ?? getAudioContext()
    return this.open.at(heardTime(ctx) - this.startTime)
  }

  /** Vowel spread (-1 rounded to +1 wide) for the sound being heard. */
  mouthShape(): number {
    if (!this.started || this.stopped || !this.shape) return 0
    const ctx = this.ctx ?? getAudioContext()
    return this.shape.at(heardTime(ctx) - this.startTime)
  }

  /** Resolves once every queued chunk has been played out. */
  waitForEnd(): Promise<void> {
    if (!this.endPromise) {
      this.endPromise = new Promise<void>((resolve) => {
        this.endResolve = resolve
        // Nothing was ever queued, so there is nothing left to wait for.
        if (!this.started || this.stopped) {
          resolve()
          this.endResolve = null
          return
        }
        this.armEndTimer()
      })
    }
    return this.endPromise
  }

  private armEndTimer(): void {
    if (this.endTimer) {
      clearTimeout(this.endTimer)
      this.endTimer = null
    }
    if (!this.started || this.stopped) return
    const ctx = this.ctx
    if (!ctx) return
    const remaining = (this.nextTime - ctx.currentTime) * 1000
    this.endTimer = setTimeout(() => {
      this.endTimer = null
      if (this.ctx && this.ctx.currentTime < this.nextTime - 0.01) {
        this.armEndTimer()
        return
      }
      this.endResolve?.()
      this.endResolve = null
    }, Math.max(0, remaining) + 30)
  }

  stop(): void {
    this.stopped = true
    for (const source of this.sources) {
      try {
        source.stop()
      } catch {
        // Already stopped.
      }
      source.disconnect()
    }
    this.sources = []
    if (this.endTimer) {
      clearTimeout(this.endTimer)
      this.endTimer = null
    }
    this.endResolve?.()
    this.endResolve = null
    if (this.gain) {
      this.gain.disconnect()
      this.gain = null
    }
    this.open = null
    this.shape = null
    this.started = false
  }
}
