import type { MouthStateId } from '../../types/character'

/**
 * Mouth from the sound alone.
 *
 * Loudness (150–1500 Hz, normalised, with a short local contrast) picks
 * closed, half, or open. A vowel cue on the same frames picks round (o, u)
 * or wide (i, e) once the mouth is already open. The cue leads the sound
 * by 30 ms. Nothing here reads the sentence text.
 */

const FPS = 100
const LEAD = 3
const HALF_AT = 0.12
const OPEN_AT = 0.5
const HYST = 0.04
const HOLD_S = 0.055
const VOWEL_IN = 0.65
const VOWEL_OUT = 0.35

const BACK = [300, 900, 1800, 3500]
const CLOSE = [250, 650, 650, 1300]
const PRIOR = 15
const ROUND_AT = 10
const WIDE_AT = 3
const CLOSE_AT = 8

export function speechTracks(
  samples: Float32Array,
  sampleRate: number,
): { open: Float32Array; vowel: Float32Array } {
  const level = levelTrack(samples, sampleRate)
  const vowel = vowelTrack(samples, sampleRate, level)
  return { open: shiftLead(level), vowel: shiftLead(vowel) }
}

export function sampleTrack(track: Float32Array, seconds: number): number {
  if (!track.length || seconds < 0) return 0
  const f = seconds * FPS
  const i = Math.min(track.length - 1, Math.floor(f))
  const next = Math.min(track.length - 1, i + 1)
  const k = Math.min(1, Math.max(0, f - i))
  return (track[i] ?? 0) + ((track[next] ?? 0) - (track[i] ?? 0)) * k
}

/** Keeps a plate up for at least 55 ms, and does not flicker around the thresholds. */
export class MouthDrive {
  private amp = 0
  private shape: '' | 'round' | 'wide' = ''
  private frame: MouthStateId = 'rest'
  private held = 1

  reset(): void {
    this.amp = 0
    this.shape = ''
    this.frame = 'rest'
    this.held = 1
  }

  step(openness: number, vowel: number, dt: number, has: (id: MouthStateId) => boolean): MouthStateId {
    const m = clamp(openness, 0, 1)
    const v = clamp(vowel, -1, 1)
    this.held += Math.max(0, dt)
    let amp = this.amp
    if (amp === 0 && m > HALF_AT + HYST) amp = m > OPEN_AT + HYST ? 2 : 1
    else if (amp === 1 && (m < HALF_AT - HYST || m > OPEN_AT + HYST)) amp = m < HALF_AT - HYST ? 0 : 2
    else if (amp === 2 && m < OPEN_AT - HYST) amp = m < HALF_AT - HYST ? 0 : 1

    let shape = this.shape
    if (!shape || (shape === 'round' ? v > -VOWEL_OUT : v < VOWEL_OUT)) {
      shape = v < -VOWEL_IN ? 'round' : v > VOWEL_IN ? 'wide' : ''
    }
    const want = pickPlate(amp, shape, has)
    if (want === this.frame) {
      this.amp = amp
      this.shape = shape
    } else if (this.held >= HOLD_S) {
      this.frame = want
      this.amp = amp
      this.shape = shape
      this.held = 0
    }
    return this.frame
  }
}

function pickPlate(amp: number, shape: '' | 'round' | 'wide', has: (id: MouthStateId) => boolean): MouthStateId {
  if (amp > 0 && shape === 'round' && has('round')) return 'round'
  if (amp > 0 && shape === 'wide' && (has('teeth') || has('wide'))) return has('teeth') ? 'teeth' : 'wide'
  if (amp === 2) return has('open') ? 'open' : 'half'
  if (amp === 1) return has('half') ? 'half' : has('open') ? 'open' : 'rest'
  return 'rest'
}

function shiftLead(track: Float32Array): Float32Array {
  return Float32Array.from({ length: track.length }, (_, i) => track[i + LEAD] ?? 0)
}

export function levelTrack(samples: Float32Array, sampleRate: number): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate / FPS))
  const n = Math.ceil(samples.length / hop)
  const low = 1 - Math.exp((-2 * Math.PI * 1500) / sampleRate)
  const high = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate)
  const sum = new Float32Array(n)
  let lowState = 0
  let highState = 0
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i] ?? 0
    lowState += (s - lowState) * low
    highState += (lowState - highState) * high
    const v = lowState - highState
    sum[Math.floor(i / hop)] += v * v
  }
  const raw = new Float32Array(n)
  let max = 0
  for (let i = 0; i < n; i += 1) {
    raw[i] = Math.sqrt((sum[i] + (sum[i + 1] ?? 0)) / (2 * hop))
    max = Math.max(max, raw[i])
  }
  if (!max) return raw
  const voiced = Array.from(raw)
    .filter((v) => v > max * 0.05)
    .sort((a, b) => a - b)
  const ref = voiced[Math.floor(voiced.length * 0.9)] || max
  const gate = ref * 0.1
  const level = raw.map((v) => Math.pow(clamp((v - gate) / Math.max(ref - gate, 1e-6), 0, 1), 0.75))
  const span = 10
  const out = new Float32Array(n)
  let smooth = 0
  for (let i = 0; i < n; i += 1) {
    let avg = 0
    for (let j = i - span; j <= i + span; j += 1) avg += level[Math.min(n - 1, Math.max(0, j))] ?? 0
    avg /= span * 2 + 1
    const opened = clamp((level[i] ?? 0) * 0.6 + ((level[i] ?? 0) - avg) * 1.2, 0, 1)
    smooth += (opened - smooth) * (opened > smooth ? 0.6 : 0.45)
    out[i] = smooth
  }
  return out
}

class VowelCue {
  center = PRIOR
  value = 0
  private seen = 0

  push(power: Float32Array, hz: number, level: number, dt: number): number {
    const band = (a: number, b: number) => {
      let s = 1e-12
      for (let k = Math.ceil(a / hz); k * hz < b && k < power.length; k += 1) s += power[k] ?? 0
      return s
    }
    const back = 10 * Math.log10(band(BACK[0], BACK[1]) / band(BACK[2], BACK[3]))
    const close = 10 * Math.log10(band(CLOSE[0], CLOSE[1]) / band(CLOSE[2], CLOSE[3]))
    let target = 0
    if (level > 0.15) {
      if (level > 0.3) {
        this.seen += dt
        const k = Math.min(1, dt / Math.min(3, 0.3 + this.seen))
        this.center += (clamp(back, 8, 24) - this.center) * k
      }
      const round = (back - this.center) / ROUND_AT
      const wide = ((this.center - back) / WIDE_AT) * Math.min(1, Math.max(0, (close - CLOSE_AT + 4) / 4))
      target = clamp(wide > 0 ? wide : -Math.max(0, round), -1, 1)
    }
    this.value += (target - this.value) * Math.min(1, dt / 0.035)
    return this.value
  }
}

function vowelTrack(samples: Float32Array, sampleRate: number, level: Float32Array): Float32Array {
  const hop = sampleRate / FPS
  const size = 1 << Math.round(Math.log2(0.0213 * sampleRate))
  const win = Float32Array.from({ length: size }, (_, i) => {
    return 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (size - 1))
  })
  const re = new Float32Array(size)
  const im = new Float32Array(size)
  const power = new Float32Array(size / 2)
  const out = new Float32Array(level.length)
  const cue = new VowelCue()
  for (let frame = 0; frame < level.length; frame += 1) {
    const center = Math.round(frame * hop)
    for (let i = 0; i < size; i += 1) {
      const j = center - size / 2 + i
      re[i] = (j >= 0 && j < samples.length ? (samples[j] ?? 0) : 0) * (win[i] ?? 0)
      im[i] = 0
    }
    fft(re, im)
    for (let k = 0; k < size / 2; k += 1) power[k] = (re[k] ?? 0) ** 2 + (im[k] ?? 0) ** 2
    out[frame] = cue.push(power, sampleRate / size, level[frame] ?? 0, 1 / FPS)
  }
  return out
}

function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j] ?? 0, re[i] ?? 0]
      ;[im[i], im[j]] = [im[j] ?? 0, im[i] ?? 0]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len
    const wr = Math.cos(angle)
    const wi = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k += 1) {
        const p = i + k
        const q = p + len / 2
        const tr = (re[q] ?? 0) * cr - (im[q] ?? 0) * ci
        const ti = (re[q] ?? 0) * ci + (im[q] ?? 0) * cr
        re[q] = (re[p] ?? 0) - tr
        im[q] = (im[p] ?? 0) - ti
        re[p] = (re[p] ?? 0) + tr
        im[p] = (im[p] ?? 0) + ti
        const next = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = next
      }
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
