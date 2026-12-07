import { describe, expect, it } from 'vitest'
import { openTrack, sampleTrack, shapeTrack, StreamingOpenTrack, StreamingShapeTrack } from '../../src/services/audio/openTrack'

const RATE = 24000

/** Syllable-like bursts: a voiced tone whose loudness rises and falls 4–6 times a second. */
function speechLike(seconds: number, seed = 7): Float32Array {
  let s = seed
  const rand = () => {
    s = (s * 16807) % 2147483647
    return s / 2147483647
  }
  const out = new Float32Array(Math.round(seconds * RATE))
  let t = 0.15
  const syllables: Array<{ start: number; end: number; peak: number }> = []
  while (t < seconds - 0.2) {
    const len = 0.12 + rand() * 0.12
    syllables.push({ start: t, end: t + len, peak: 0.25 + rand() * 0.5 })
    t += len + 0.03 + rand() * (rand() < 0.15 ? 0.35 : 0.08)
  }
  for (const syl of syllables) {
    const a = Math.round(syl.start * RATE)
    const b = Math.round(syl.end * RATE)
    for (let i = a; i < b; i += 1) {
      const u = (i - a) / (b - a)
      const env = Math.sin(Math.PI * u) ** 0.7 * syl.peak
      const x = i / RATE
      out[i] = env * (0.7 * Math.sin(2 * Math.PI * 220 * x) + 0.3 * Math.sin(2 * Math.PI * 660 * x))
    }
  }
  for (let i = 0; i < out.length; i += 1) out[i] += (rand() - 0.5) * 0.004
  return out
}

function streamed(samples: Float32Array, chunk: (i: number) => number): StreamingOpenTrack {
  const track = new StreamingOpenTrack(RATE)
  for (let at = 0, n = 0; at < samples.length; n += 1) {
    const size = chunk(n)
    track.push(samples.subarray(at, at + size))
    at += size
  }
  track.finish()
  return track
}

describe('StreamingOpenTrack', () => {
  const samples = speechLike(6)
  const whole = openTrack(samples, RATE)

  it('follows the whole-clip track', () => {
    const track = streamed(samples, () => 2400)
    let err = 0
    for (let i = 0; i < whole.length; i += 1) err += Math.abs(track.at(i / 100) - sampleTrack(whole, i / 100))
    expect(err / whole.length).toBeLessThan(0.08)
  })

  it('does not depend on how the sound is cut into chunks', () => {
    const a = streamed(samples, () => 480)
    const b = streamed(samples, (n) => 137 + ((n * 7919) % 4000))
    for (let i = 0; i < whole.length; i += 1) expect(a.at(i / 100)).toBeCloseTo(b.at(i / 100), 9)
  })

  it('gives a usable value before the window is complete', () => {
    const track = new StreamingOpenTrack(RATE)
    const half = Math.round(1.5 * RATE)
    track.push(samples.subarray(0, half))
    const edge = half / RATE - 0.05
    const value = track.at(edge)
    expect(value).toBeGreaterThanOrEqual(0)
    expect(value).toBeLessThanOrEqual(1)
    expect(track.at(0)).toBeGreaterThanOrEqual(0)
  })

  it('keeps the mouth shut on the breath before the first word', () => {
    // A live stream often opens with a little room tone or breath; measured
    // against itself, that used to read as full loudness.
    const lead = new Float32Array(Math.round(0.35 * RATE))
    for (let i = 0; i < lead.length; i += 1) lead[i] = Math.sin(i * 0.017) * 0.0016
    const composed: Float32Array = new Float32Array(lead.length + samples.length)
    composed.set(lead, 0)
    composed.set(samples, lead.length)
    const track = streamed(composed, () => 2400)
    for (let t = 0; t < 0.3; t += 0.02) expect(track.at(t)).toBeLessThan(0.05)
    const after = Array.from({ length: 80 }, (_, i) => track.at(0.5 + i * 0.01))
    expect(Math.max(...after)).toBeGreaterThan(0.3)
  })

  it('streams vowel shape identically across chunk sizes', () => {
    const wholeShape = shapeTrack(samples, RATE)
    const a = new StreamingShapeTrack(RATE)
    const b = new StreamingShapeTrack(RATE)
    for (let at = 0; at < samples.length; at += 480) a.push(samples.subarray(at, at + 480))
    for (let at = 0, n = 0; at < samples.length; n += 1) {
      const step = 199 + ((n * 1009) % 2400)
      b.push(samples.subarray(at, at + step))
      at += step
    }
    a.finish()
    b.finish()
    for (let i = 0; i < wholeShape.length; i += 5) {
      expect(a.at(i / 100)).toBeCloseTo(b.at(i / 100), 6)
      expect(a.at(i / 100)).toBeCloseTo(sampleTrack(wholeShape, i / 100), 3)
    }
  })
})
