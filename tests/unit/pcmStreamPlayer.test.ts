import { beforeAll, describe, expect, it } from 'vitest'

const SAMPLE_RATE = 24000

class FakeAudioContext {
  currentTime = 0
  state = 'running'
  /** Device latency is only reported through the output timestamp here. */
  outputLatency = 0
  destination = {}
  createdBuffers: Array<{ length: number; sampleRate: number }> = []
  scheduled: Array<{ startAt: number; duration: number }> = []

  /** The sound leaving the speaker is 150 ms behind the render clock. */
  getOutputTimestamp() {
    return { contextTime: Math.max(0, this.currentTime - 0.15), performanceTime: 0 }
  }

  createGain() {
    return {
      gain: { value: 1 },
      connect: () => {},
      disconnect: () => {},
    }
  }

  createBuffer(_channels: number, length: number, sampleRate: number) {
    this.createdBuffers.push({ length, sampleRate })
    const data = new Float32Array(length)
    return {
      length,
      sampleRate,
      numberOfChannels: 1,
      duration: length / sampleRate,
      getChannelData: () => data,
      copyToChannel: (source: Float32Array) => {
        data.set(source)
      },
    }
  }

  createBufferSource() {
    const source = {
      buffer: null as { duration: number } | null,
      connect: () => {},
      disconnect: () => {},
      start: (at: number) => {
        this.scheduled.push({ startAt: at, duration: source.buffer?.duration ?? 0 })
      },
      stop: () => {},
    }
    return source
  }

  async resume() {
    this.state = 'running'
  }
}

let context: FakeAudioContext

beforeAll(() => {
  ;(globalThis as unknown as { AudioContext: unknown }).AudioContext = function AudioContextStub() {
    context = new FakeAudioContext()
    return context
  }
})

/** A rounded vowel: energy low and close to the first formant. */
function roundedVowelPcm(seconds: number): Int16Array {
  const count = Math.round(seconds * SAMPLE_RATE)
  const pcm = new Int16Array(count)
  for (let i = 0; i < count; i += 1) {
    const value = Math.sin((i / SAMPLE_RATE) * Math.PI * 2 * 320) * 0.4
    pcm[i] = Math.round(value * 32767)
  }
  return pcm
}

describe('pcm stream player', () => {
  it('schedules chunks back to back on the audio clock', async () => {
    const { PcmStreamPlayer } = await import('../../src/services/audio/pcmStreamPlayer')
    const player = new PcmStreamPlayer()
    await player.prepare()
    player.append(roundedVowelPcm(0.5), SAMPLE_RATE)
    player.append(roundedVowelPcm(0.5), SAMPLE_RATE)

    expect(context.scheduled.length).toBe(2)
    const [first, second] = context.scheduled
    expect(first.startAt).toBeGreaterThan(0)
    // The second chunk has to start exactly where the first one ends.
    expect(second.startAt).toBeCloseTo(first.startAt + first.duration, 6)
    expect(second.duration).toBeCloseTo(0.5, 3)
    player.stop()
  })

  it('opens the mouth for the audio being heard, and not before', async () => {
    const { PcmStreamPlayer } = await import('../../src/services/audio/pcmStreamPlayer')
    const player = new PcmStreamPlayer()
    context.currentTime = 0
    await player.prepare()
    player.append(roundedVowelPcm(1), SAMPLE_RATE)

    context.currentTime = 0.01
    expect(player.openness()).toBe(0)

    context.currentTime = 0.56
    expect(player.openness()).toBeGreaterThan(0.1)
    player.stop()
  })

  it('waits for the sound to reach the ear on a slow output', async () => {
    const { PcmStreamPlayer } = await import('../../src/services/audio/pcmStreamPlayer')
    const player = new PcmStreamPlayer()
    context.currentTime = 0
    await player.prepare()
    player.append(roundedVowelPcm(1), SAMPLE_RATE)
    // Audio has been running for 100 ms but, with 150 ms of output latency,
    // nothing is audible yet; the mouth must stay shut.
    context.currentTime = 0.2
    expect(player.openness()).toBe(0)
    player.stop()
  })

  it('re-anchors the timeline when a chunk arrives after the graph ran dry', async () => {
    const { PcmStreamPlayer } = await import('../../src/services/audio/pcmStreamPlayer')
    const player = new PcmStreamPlayer()
    context.currentTime = 0
    await player.prepare()
    const before = context.scheduled.length
    player.append(roundedVowelPcm(0.2), SAMPLE_RATE)
    expect(context.scheduled[before].startAt).toBeCloseTo(0.1, 3)
    // 600 ms later the next chunk shows up; the slot it was meant for is long gone.
    context.currentTime = 0.6
    player.append(roundedVowelPcm(0.2), SAMPLE_RATE)
    const second = context.scheduled[context.scheduled.length - 1]
    expect(second.startAt).toBeGreaterThanOrEqual(0.6)
    player.stop()
  })

  it('resolves the end promise when nothing was played', async () => {    const { PcmStreamPlayer } = await import('../../src/services/audio/pcmStreamPlayer')
    const player = new PcmStreamPlayer()
    await player.prepare()
    await expect(player.waitForEnd()).resolves.toBeUndefined()
    player.stop()
  })

  it('accepts audio again after a stop', async () => {
    const { PcmStreamPlayer } = await import('../../src/services/audio/pcmStreamPlayer')
    const player = new PcmStreamPlayer()
    await player.prepare()
    player.stop()
    // A queue stops the player before every utterance; a stopped player must
    // not keep dropping the next stream.
    await player.prepare()
    const before = context.scheduled.length
    player.append(roundedVowelPcm(0.2), SAMPLE_RATE)
    expect(context.scheduled.length).toBe(before + 1)
    player.stop()
  })
})
