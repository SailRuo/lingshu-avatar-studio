/**
 * Mouth openness from the sound alone: loudness in 150–1500 Hz, normalised
 * against the loud voiced frames, with a short local contrast so syllables
 * separate. Nothing here reads the sentence text.
 */

const FPS = 100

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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
