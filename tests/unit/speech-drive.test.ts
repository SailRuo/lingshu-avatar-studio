import { describe, expect, it } from 'vitest'
import { levelTrack, sampleTrack, shapeTrack } from '../../src/services/audio/speechDrive'

function tone(hz: number, seconds = 0.8, sampleRate = 16000): Float32Array {
  return formants([hz], seconds, sampleRate)
}

function formants(parts: number[], seconds = 0.8, sampleRate = 16000): Float32Array {
  const count = Math.floor(sampleRate * seconds)
  const out = new Float32Array(count)
  for (let i = 0; i < count; i += 1) {
    const env = Math.sin((Math.PI * i) / count)
    let s = 0
    for (const hz of parts) s += Math.sin((2 * Math.PI * hz * i) / sampleRate)
    out[i] = (s / parts.length) * 0.4 * env
  }
  return out
}

describe('speech drive', () => {
  it('opens on a loud tone and stays shut in the silence around it', () => {
    const open = levelTrack(tone(180), 16000)
    const mid = sampleTrack(open, 0.4)
    const edge = sampleTrack(open, 0.02)
    expect(mid).toBeGreaterThan(0.5)
    expect(edge).toBeLessThan(0.12)
  })

  it('distinguishes low rounded vowels from bright spread sounds', () => {
    const low = sampleTrack(shapeTrack(tone(220), 16000), 0.4)
    const bright = sampleTrack(shapeTrack(tone(1800), 16000), 0.4)
    expect(low).toBeLessThan(-0.3)
    expect(bright).toBeGreaterThan(0.3)
  })
})
