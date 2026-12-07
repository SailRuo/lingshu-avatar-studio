/**
 * Mouth openness from the sound alone: loudness in 150–1500 Hz, normalised
 * against the loud voiced frames, with a short local contrast so syllables
 * separate. Nothing here reads the sentence text.
 */

const FPS = 100

/**
 * Voice-band loudness below which the mouth stays shut however quiet the rest
 * of the clip is. A live TTS stream can open with breath or room tone; measured
 * against itself that reads as full loudness, which used to move the mouth
 * before the first word was heard.
 */
export const SILENCE_FLOOR = 0.004

export function sampleTrack(track: Float32Array, seconds: number): number {
  if (!track.length || seconds < 0) return 0
  const f = seconds * FPS
  const i = Math.min(track.length - 1, Math.floor(f))
  const next = Math.min(track.length - 1, i + 1)
  const k = Math.min(1, Math.max(0, f - i))
  return (track[i] ?? 0) + ((track[next] ?? 0) - (track[i] ?? 0)) * k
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
  const gate = Math.max(ref * 0.1, SILENCE_FLOOR)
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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Vowel spread (-1 = rounded o/u, +1 = spread i/e/a) from the sound alone:
 * compares bright voiced energy (850–3000 Hz) against low formants (150–650 Hz).
 */
export function shapeTrack(samples: Float32Array, sampleRate: number): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate / FPS))
  const n = Math.ceil(samples.length / hop)
  const lpLow = 1 - Math.exp((-2 * Math.PI * 650) / sampleRate)
  const hpLow = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate)
  const lpHigh = 1 - Math.exp((-2 * Math.PI * 3000) / sampleRate)
  const hpHigh = 1 - Math.exp((-2 * Math.PI * 850) / sampleRate)
  const sumLow = new Float32Array(n)
  const sumHigh = new Float32Array(n)
  let l1 = 0
  let l2 = 0
  let h1 = 0
  let h2 = 0
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i] ?? 0
    l1 += (s - l1) * lpLow
    l2 += (l1 - l2) * hpLow
    const vl = l1 - l2
    h1 += (s - h1) * lpHigh
    h2 += (h1 - h2) * hpHigh
    const vh = h1 - h2
    const idx = Math.floor(i / hop)
    sumLow[idx] += vl * vl
    sumHigh[idx] += vh * vh
  }
  const out = new Float32Array(n)
  let smooth = 0
  for (let i = 0; i < n; i += 1) {
    const lowRms = Math.sqrt((sumLow[i] + (sumLow[i + 1] ?? 0)) / (2 * hop))
    const highRms = Math.sqrt((sumHigh[i] + (sumHigh[i + 1] ?? 0)) / (2 * hop))
    const total = lowRms + highRms
    const raw =
      total < SILENCE_FLOOR
        ? 0
        : clamp(((highRms - lowRms * 0.72) / (highRms + lowRms * 0.72 + 1e-6)) * 1.9, -1, 1)
    smooth += (raw - smooth) * 0.32
    out[i] = smooth
  }
  return out
}
