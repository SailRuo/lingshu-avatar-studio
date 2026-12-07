import { sampleTrack, shapeTrack } from './speechDrive'
import { openTrack } from './openTrack'

let sharedContext: AudioContext | null = null

export function getAudioContext(): AudioContext {
  if (!sharedContext) {
    sharedContext = new AudioContext()
  }
  return sharedContext
}

export async function ensureAudioUnlocked(): Promise<AudioContext> {
  const ctx = getAudioContext()
  if (ctx.state === 'suspended') await ctx.resume()
  return ctx
}

/** Last resort when the context does not report its output latency. */
const FALLBACK_OUTPUT_DELAY = 0.08

/**
 * How long a sound scheduled on the audio clock takes to reach the ear.
 *
 * The mouth is sampled at `currentTime - delay`, so it shows what is being
 * heard rather than what is merely being rendered. Without this, speech on a
 * slow output (Bluetooth headphones report 150-300 ms) leaves the mouth moving
 * well before any sound arrives.
 */
export function outputDelay(ctx: AudioContext): number {
  const latency = (ctx as AudioContext & { outputLatency?: number }).outputLatency
  const measured = typeof latency === 'number' && latency > 0 ? latency : 0
  // Never assume less than the old fixed 80 ms: a mouth that starts late reads
  // as breathiness, a mouth that starts early reads as a bug.
  return Math.min(0.5, Math.max(measured, FALLBACK_OUTPUT_DELAY))
}

/**
 * The audio-clock time of the sound leaving the speaker right now.
 *
 * `getOutputTimestamp` reports the position that is actually being played, so
 * it includes whatever delay the device and the browser add, without having to
 * guess a latency. Where it is missing (or stale) a conservative delay is
 * subtracted instead.
 */
export function heardTime(ctx: AudioContext): number {
  const at = ctx.getOutputTimestamp?.().contextTime
  if (typeof at === 'number' && at > 0 && ctx.currentTime - at < 0.5) return at
  return ctx.currentTime - outputDelay(ctx)
}

let unlockInstalled = false

/**
 * Unlocks audio on the first user gesture.
 *
 * WebKit refuses to resume an AudioContext outside a gesture, and speech is
 * only played once synthesis returns, seconds after the click that started it.
 * By then the gesture is gone and resume() silently leaves the context
 * suspended: the audio graph is built, the source starts, and nothing is
 * heard. Resuming here, while the gesture is still live, is what makes later
 * playback audible.
 */
export function installAudioUnlock(): void {
  if (unlockInstalled || typeof window === 'undefined') return
  unlockInstalled = true
  const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart']
  const unlock = () => {
    const ctx = getAudioContext()
    // Keep the listeners until the context is actually running: a single
    // attempt can be ignored before the page has settled, and removing them
    // then leaves audio silently muted for the rest of the session.
    void (async () => {
      try {
        if (ctx.state !== 'running') await ctx.resume()
      } catch {
        return
      }
      if (ctx.state !== 'running') return
      // A one-sample silent buffer is what WebKit accepts as "played audio";
      // some versions keep the context muted until it has produced something.
      const buffer = ctx.createBuffer(1, 1, ctx.sampleRate)
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(ctx.destination)
      source.start(0)
      for (const event of events) window.removeEventListener(event, unlock, true)
    })()
  }
  for (const event of events) window.addEventListener(event, unlock, true)
}

export class SpeechPlayer {
  private source: AudioBufferSourceNode | null = null
  private gain: GainNode | null = null
  private open: Float32Array | null = null
  private shape: Float32Array | null = null
  private startedAt = 0
  private ended = false
  private stopResolve: (() => void) | null = null

  get isPlaying(): boolean {
    return !!this.source && !this.ended
  }

  async play(blob: Blob): Promise<void> {
    const ctx = await ensureAudioUnlocked()
    if (ctx.state !== 'running') {
      // One more attempt outside the original gesture. If the context still
      // refuses to run, saying nothing would look like a silent bug: nothing
      // is heard and speak() never resolves. Say what happened instead.
      try {
        await ctx.resume()
      } catch {
        // fall through to the check below
      }
    }
    if (ctx.state !== 'running') {
      throw new Error('系统暂时不允许播放音频，请点击页面任意位置后重新发送。')
    }
    const buffer = await ctx.decodeAudioData(await blob.arrayBuffer())
    this.stop()
    const mono = buffer.getChannelData(0)
    this.open = openTrack(mono, buffer.sampleRate)
    this.shape = shapeTrack(mono, buffer.sampleRate)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    const gain = ctx.createGain()
    gain.gain.value = 1
    source.connect(gain)
    gain.connect(ctx.destination)
    this.source = source
    this.gain = gain
    this.startedAt = ctx.currentTime + 0.035
    this.ended = false
    const done = new Promise<void>((resolve) => {
      this.stopResolve = resolve
      source.onended = () => {
        this.ended = true
        this.source = null
        this.stopResolve = null
        resolve()
      }
    })
    source.start(this.startedAt)
    return done
  }

  /** How open the mouth is for the sound being heard, 0..1. */
  openness(): number {
    if (!this.source || !this.open) return 0
    const ctx = getAudioContext()
    return sampleTrack(this.open, heardTime(ctx) - this.startedAt)
  }

  /** Vowel spread (-1 rounded to +1 wide) for the sound being heard. */
  mouthShape(): number {
    if (!this.source || !this.shape) return 0
    const ctx = getAudioContext()
    return sampleTrack(this.shape, heardTime(ctx) - this.startedAt)
  }

  stop(): void {
    if (this.source) {
      try {
        this.source.stop()
      } catch {
        // already stopped
      }
      this.source.disconnect()
      this.source = null
    }
    if (this.gain) {
      this.gain.disconnect()
      this.gain = null
    }
    this.open = null
    this.shape = null
    this.ended = true
    this.stopResolve?.()
    this.stopResolve = null
  }
}
