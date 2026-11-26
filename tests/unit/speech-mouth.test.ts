import { describe, expect, it } from 'vitest'
import { classifyMouthShape } from '../../src/services/audio/mouthStates'
import {
  mouthCues,
  mouthStateAt,
  shapeForSpeechState,
  syllablesOf,
} from '../../src/services/audio/speechMouth'

const SAMPLE_RATE = 44100

function burst(at: number, duration: number, amplitude: number, into: Float32Array): void {
  const start = Math.round(at * SAMPLE_RATE)
  const count = Math.round(duration * SAMPLE_RATE)
  for (let i = 0; i < count; i += 1) {
    const index = start + i
    if (index >= into.length) break
    const envelope = Math.sin((Math.PI * i) / count)
    into[index] += Math.sin((i / SAMPLE_RATE) * Math.PI * 2 * 180) * amplitude * envelope
  }
}

describe('speech mouth', () => {
  it('picks a different picture for spread, open, and rounded vowels', () => {
    const syllables = syllablesOf('你好，我是小栗。今天天气不错。')
    expect(syllables.map((item) => item.text).join('')).toBe('你好我是小栗今天天气不错')
    const byText = Object.fromEntries(syllables.map((item) => [item.text, item]))
    expect(byText['你']?.vowel).toBe('teeth')
    expect(byText['好']?.vowel).toBe('round')
    expect(byText['我']?.vowel).toBe('round')
    expect(byText['是']?.vowel).toBe('teeth')
    expect(byText['小']?.vowel).toBe('round')
    expect(byText['天']?.vowel).toBe('open')
    expect(byText['不']?.attack).toBe('rest')
    expect(byText['不']?.vowel).toBe('purse')
    expect(byText['错']?.vowel).toBe('round')
    expect(new Set(syllables.map((item) => item.vowel))).toEqual(new Set(['teeth', 'open', 'round', 'purse']))
  })

  it('opens on 啊, rounds 不, and closes between them', () => {
    const samples = new Float32Array(SAMPLE_RATE * 1.4)
    burst(0.2, 0.18, 0.5, samples)
    burst(0.55, 0.18, 0.45, samples)
    burst(0.95, 0.18, 0.5, samples)
    const cues = mouthCues('啊不啊', samples, SAMPLE_RATE)
    expect(cues).not.toBeNull()
    expect(mouthStateAt(cues ?? [], 0.05)).toBe('rest')
    expect(mouthStateAt(cues ?? [], 0.26)).toBe('open')
    expect(mouthStateAt(cues ?? [], 0.4)).toBe('rest')
    const duringBu = [0.55, 0.6, 0.65].some((time) => mouthStateAt(cues ?? [], time) === 'purse')
    expect(duringBu).toBe(true)
    expect(mouthStateAt(cues ?? [], 1.0)).toBe('open')
  })

  it('keeps the second clause off the first burst', () => {
    const samples = new Float32Array(SAMPLE_RATE * 1.2)
    burst(0.15, 0.25, 0.5, samples)
    burst(0.7, 0.22, 0.5, samples)
    const cues = mouthCues('好，你', samples, SAMPLE_RATE)
    expect(mouthStateAt(cues ?? [], 0.25)).toBe('round')
    expect(mouthStateAt(cues ?? [], 0.55)).toBe('rest')
    expect(mouthStateAt(cues ?? [], 0.78)).toBe('teeth')
  })

  it('rounds 早, keeps 上 open, and closes between 看看', () => {
    const zao = Object.fromEntries(syllablesOf('早上再看看花').map((item) => [item.text, item.vowel]))
    expect(zao['早']).toBe('round')
    expect(zao['上']).toBe('open')
    expect(zao['看']).toBe('open')
    expect(zao['花']).toBe('open')
    const samples = new Float32Array(SAMPLE_RATE * 1.2)
    burst(0.2, 0.5, 0.5, samples)
    const cues = mouthCues('看看', samples, SAMPLE_RATE) ?? []
    expect(cues.map((cue) => cue[1])).toEqual(['rest', 'open', 'rest', 'open', 'rest'])
    const closed = cues.find((cue, index) => cue[1] === 'rest' && index > 0 && index < cues.length - 1)
    const secondOpen = cues.filter((cue) => cue[1] === 'open')[1]
    expect(closed).toBeTruthy()
    expect(secondOpen && closed && secondOpen[0] - closed[0]).toBeGreaterThan(0.04)
  })

  it('classifies the planned shapes as closed, small, or open', () => {
    expect(classifyMouthShape(shapeForSpeechState('rest', 0))).toBe('rest')
    expect(classifyMouthShape(shapeForSpeechState('teeth', 0.4))).toBe('teeth')
    expect(classifyMouthShape(shapeForSpeechState('open', 0.6))).toBe('open')
    expect(classifyMouthShape(shapeForSpeechState('round', 0.5))).toBe('round')
  })
})
