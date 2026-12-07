import type { FaceLayerId } from '../../types/character'

/** The three picture states speech can switch between, smallest opening first. */
export type MouthFrameId = Extract<FaceLayerId, 'mouthSmall' | 'mouthMid' | 'mouthWide'>

export interface MouthFrameSpec {
  id: MouthFrameId
  /** Mouth openness this picture stands for, 0..1 of the rig's full opening. */
  open: number
  label: string
}

export const MOUTH_FRAMES: MouthFrameSpec[] = [
  { id: 'mouthSmall', open: 0.38, label: '微开' },
  { id: 'mouthMid', open: 0.7, label: '半开' },
  { id: 'mouthWide', open: 1, label: '全开' },
]

export function mouthFrameById(id: MouthFrameId): MouthFrameSpec | undefined {
  return MOUTH_FRAMES.find((frame) => frame.id === id)
}

/** One picture to draw for this openness, or a blend of the two it sits between. */
export interface MouthFrameBlend {
  index: number
  alpha: number
}

/**
 * Which pictures to draw for an openness. Below the smallest picture the first
 * one fades in; between two pictures both are drawn with complementary alpha,
 * so the mouth keeps moving smoothly instead of stepping.
 */
export function mouthFrameBlend(open: number, opens: number[]): MouthFrameBlend[] {
  if (!opens.length) return []
  const t = Math.min(1, Math.max(0, open))
  let prev = -1
  let next = -1
  for (let i = 0; i < opens.length; i++) {
    if (opens[i] <= t) prev = i
    else {
      next = i
      break
    }
  }
  if (prev < 0) {
    // Only the first picture exists this low: fade it in rather than pop.
    return [{ index: next < 0 ? 0 : next, alpha: Math.min(1, t / 0.15) }]
  }
  if (next < 0) return [{ index: prev, alpha: 1 }]
  const span = Math.max(0.001, opens[next] - opens[prev])
  const u = Math.min(1, Math.max(0, (t - opens[prev]) / span))
  return [
    { index: prev, alpha: 1 - u },
    { index: next, alpha: u },
  ]
}
