import { describe, expect, it } from 'vitest'
import type { MouthShape } from '../../src/services/audio/viseme'
import { classifyMouthShape, MouthStateMachine } from '../../src/services/audio/mouthStates'

function shape(partial: Partial<MouthShape>): MouthShape {
  return {
    viseme: 'rest',
    openness: 0,
    width: 0,
    roundness: 0,
    teeth: 0,
    level: 0,
    ...partial,
  }
}

describe('mouth state classifier', () => {
  it('keeps a closed mouth at rest', () => {
    expect(classifyMouthShape(shape({ openness: 0.05 }))).toBe('rest')
  })

  it('reads a wide-open vowel as open', () => {
    expect(classifyMouthShape(shape({ openness: 0.8 }))).toBe('open')
  })

  it('reads rounded lips as round', () => {
    expect(classifyMouthShape(shape({ openness: 0.4, roundness: 0.9 }))).toBe('round')
  })

  it('reads spread lips as wide', () => {
    expect(classifyMouthShape(shape({ openness: 0.4, width: 0.8 }))).toBe('wide')
  })

  it('reads visible teeth as teeth', () => {
    expect(classifyMouthShape(shape({ openness: 0.3, teeth: 0.9 }))).toBe('teeth')
  })
})

describe('mouth state machine', () => {
  it('waits for a sustained shape before switching', () => {
    const machine = new MouthStateMachine(90, 70)
    const open = shape({ openness: 0.8 })
    expect(machine.update(open, 0)).toBe('rest')
    expect(machine.update(open, 40)).toBe('rest')
    expect(machine.update(open, 80)).toBe('rest')
    expect(machine.update(open, 100)).toBe('open')
  })

  it('ignores a one-frame blip', () => {
    const machine = new MouthStateMachine(90, 70)
    const open = shape({ openness: 0.8 })
    machine.update(open, 0)
    machine.update(open, 100)
    expect(machine.state).toBe('open')
    expect(machine.update(shape({ openness: 0.02 }), 110)).toBe('open')
    expect(machine.update(open, 130)).toBe('open')
    expect(machine.state).toBe('open')
  })

  it('resets to the resting state', () => {
    const machine = new MouthStateMachine(90, 70)
    const open = shape({ openness: 0.8 })
    machine.update(open, 0)
    machine.update(open, 100)
    machine.reset()
    expect(machine.state).toBe('rest')
  })
})
