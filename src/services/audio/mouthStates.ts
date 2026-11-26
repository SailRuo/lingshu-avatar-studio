import type { MouthStateId } from '../../types/character'
import type { MouthShape } from './viseme'

/**
 * Maps an analysed mouth shape onto one of the pre-rendered mouth pictures.
 *
 * The classifier is deliberately biased towards the closed states: a mouth
 * that flickers between five shapes reads worse than one that opens late, so
 * the thresholds sit high and the state machine below damps the result.
 */
export function classifyMouthShape(shape: MouthShape): MouthStateId {
  const openness = Math.max(0, Math.min(1, shape.openness))
  const teeth = Math.max(0, Math.min(1, shape.teeth))
  const roundness = Math.max(0, Math.min(1, shape.roundness))
  const width = Math.max(-1, Math.min(1, shape.width))
  if (openness < 0.12) return 'rest'
  if (teeth > 0.5 && openness < 0.7) return 'teeth'
  if (roundness > 0.6 && openness < 0.75) return 'round'
  if (width > 0.45 && openness < 0.75) return 'wide'
  // The open plate is a full gasp. Ordinary vowels stay on the small part.
  if (openness > 0.78) return 'open'
  return 'half'
}

/**
 * Keeps a mouth state from changing on every audio frame.
 *
 * A new state has to be requested for `switchAfterMs` and the current state
 * has to have been shown for `minHoldMs` before the swap happens. Both are
 * short enough to follow speech and long enough to stop the mouth from
 * chattering on a noisy envelope.
 */
export class MouthStateMachine {
  private current: MouthStateId
  private candidate: MouthStateId
  private candidateSince: number
  private changedAt: number

  constructor(
    private readonly minHoldMs = 90,
    private readonly switchAfterMs = 70,
    initial: MouthStateId = 'rest',
  ) {
    this.current = initial
    this.candidate = initial
    this.candidateSince = 0
    this.changedAt = 0
  }

  get state(): MouthStateId {
    return this.current
  }

  update(shape: MouthShape, now: number): MouthStateId {
    const target = classifyMouthShape(shape)
    if (target === this.current) {
      this.candidate = target
      this.candidateSince = now
      return this.current
    }
    if (target !== this.candidate) {
      this.candidate = target
      this.candidateSince = now
      return this.current
    }
    if (now - this.candidateSince >= this.switchAfterMs && now - this.changedAt >= this.minHoldMs) {
      this.current = target
      this.changedAt = now
    }
    return this.current
  }

  reset(state: MouthStateId = 'rest'): void {
    this.current = state
    this.candidate = state
    this.candidateSince = 0
    this.changedAt = 0
  }
}
