import { levelTrack, sampleTrack } from './speechDrive'

/** Frames the mouth leads the sound by, at 100 frames a second. */
const LEAD = 3

/**
 * How open the mouth is, 100 times a second, from the sound alone: voice band
 * loudness, normalised to the loud end of the clip, with a little local
 * contrast so syllables close between them.
 */
export function openTrack(samples: Float32Array, sampleRate: number): Float32Array {
  const level = levelTrack(samples, sampleRate)
  return Float32Array.from({ length: level.length }, (_, i) => level[i + LEAD] ?? 0)
}

export { sampleTrack }
