import { describe, expect, it } from 'vitest'
import { MouthDrive, sampleTrack, speechTracks } from '../../src/services/audio/speechDrive'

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

const has = () => true

describe('speech drive', () => {
  it('opens on a loud tone and stays shut in the silence around it', () => {
    const tracks = speechTracks(tone(180), 16000)
    const mid = sampleTrack(tracks.open, 0.4)
    const edge = sampleTrack(tracks.open, 0.02)
    expect(mid).toBeGreaterThan(0.5)
    expect(edge).toBeLessThan(0.12)
  })

  it('hears a low tone as round and a high tone as wide', () => {
    const low = speechTracks(tone(400), 16000)
    const high = speechTracks(formants([300, 2500]), 16000)
    expect(sampleTrack(low.vowel, 0.4)).toBeLessThan(0)
    expect(sampleTrack(high.vowel, 0.4)).toBeGreaterThan(0)
  })

  it('picks open, round, and teeth from loudness and the vowel', () => {
    const drive = new MouthDrive()
    expect(drive.step(0.9, 0, 0.1, has)).toBe('open')
    expect(drive.step(0.9, -0.8, 0.08, has)).toBe('round')
    expect(drive.step(0.9, 0.8, 0.08, has)).toBe('teeth')
    expect(drive.step(0, 0, 0.08, has)).toBe('rest')
  })
})
