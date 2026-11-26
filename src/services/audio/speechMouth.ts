import { pinyin } from 'pinyin-pro'
import type { MouthStateId } from '../../types/character'
import { REST_SHAPE, type MouthShape } from './viseme'

/**
 * Mouth pictures are a small shared set, not one drawing per word.
 * Any Chinese sentence is split into syllables, and each syllable picks a
 * picture from how it is pronounced:
 *
 *   closed — silence, the start of b / p / m, and the gap inside a
 *            repeated syllable such as 看看
 *   teeth  — i, in, ing, and e
 *   open   — a, ai, an, ang (上). Unrounded.
 *   round  — ao (早), o, ou, uo: a soft oval, wider than tall
 *   purse  — u: a short narrow gap, smaller than the oval
 *
 * Each picture is cued just before the middle of its own syllable. Cueing
 * a tenth of a second before the syllable starts made the next word's mouth
 * replace this one, so 早 and 上 showed the same picture.
 */

export interface SpeechSyllable {
  /** The character this syllable comes from. */
  text: string
  initial: string
  final: string
  /** Shown briefly before the vowel when it differs, otherwise null. */
  attack: MouthStateId | null
  vowel: MouthStateId
}

const BILABIAL = new Set(['b', 'p', 'm'])

function vowelOf(final: string): MouthStateId {
  if (final === 'm' || final === 'n' || final === 'ng') return 'rest'
  // 早 ao rounds off. 上 ang stays open, so the two cannot share a picture.
  if (final === 'ao' || final === 'iao') return 'round'
  if (final.includes('a')) return 'open'
  if (final === 'ui' || final === 'iu' || final === 'uei' || final === 'iou') return 'teeth'
  if (final === 'u' || final === 'ong' || final === 'iong' || final === 'v' || final === 'vn') return 'purse'
  if (final.includes('o') || final.includes('u') || final.startsWith('v')) return 'round'
  return 'teeth'
}

/** How far into the syllable the vowel is loudest. */
const VOWEL_PLACE = 0.45
/** The crossfade is 45ms, so the cue starts this much before the vowel. */
const FADE_LEAD = 0.05
const REST_LEAD = 0.08

function attackOf(initial: string): MouthStateId | null {
  // Only a lip closure is a different picture from the vowel. Other consonants
  // stay on the vowel, or the mouth flickers for one frame between two opens.
  return BILABIAL.has(initial) ? 'rest' : null
}

/** Every Chinese syllable in `text`, in order. Punctuation is not a syllable. */
export function syllablesOf(text: string): SpeechSyllable[] {
  const chars = Array.from(text).filter((ch) => /\p{Script=Han}/u.test(ch))
  if (!chars.length) return []
  const option = { type: 'array' as const, toneType: 'none' as const, nonZh: 'removed' as const }
  const initials = pinyin(text, { ...option, pattern: 'initial' })
  const finals = pinyin(text, { ...option, pattern: 'final' })
  const count = Math.min(chars.length, initials.length, finals.length)
  const syllables: SpeechSyllable[] = []
  for (let i = 0; i < count; i += 1) {
    const final = finals[i] || ''
    if (!final) continue
    const vowel = vowelOf(final)
    const initial = initials[i] || ''
    syllables.push({
      text: chars[i] ?? '',
      initial,
      final,
      vowel,
      attack: attackOf(initial),
    })
  }
  return syllables
}

interface Peak {
  t: number
  rms: number
}

function rmsSeries(samples: Float32Array, sampleRate: number, hopSec = 0.01): Peak[] {
  const hop = Math.max(1, Math.round(hopSec * sampleRate))
  const series: Peak[] = []
  for (let offset = 0; offset + hop <= samples.length; offset += hop) {
    let sum = 0
    for (let i = 0; i < hop; i += 1) {
      const s = samples[offset + i] ?? 0
      sum += s * s
    }
    series.push({ t: offset / sampleRate, rms: Math.sqrt(sum / hop) })
  }
  return series
}

const CLAUSE_BREAK = new Set(['，', '。', '！', '？', '、', '；', ',', '.', '!', '?', ';'])

interface AudioPhrase {
  start: number
  end: number
}

/** Syllables plus the indexes where the text has a pause (comma, period). */
function spoken(text: string): { syllables: SpeechSyllable[]; breaks: Set<number> } {
  const syllables = syllablesOf(text)
  const breaks = new Set<number>()
  let count = 0
  for (const ch of Array.from(text)) {
    if (/\p{Script=Han}/u.test(ch)) count += 1
    else if (CLAUSE_BREAK.has(ch) && count > 0) breaks.add(count)
  }
  return { syllables, breaks }
}

/**
 * Loud stretches of the recording. A gap shorter than 140ms is still one
 * phrase, so a single syllable is not split in half.
 */
function audioPhrases(series: Peak[]): AudioPhrase[] {
  if (!series.length) return []
  const loudest = series.reduce((max, point) => Math.max(max, point.rms), 0)
  if (loudest <= 0.0001) return []
  const floor = loudest * 0.1
  const raw: AudioPhrase[] = []
  let start = -1
  for (const point of series) {
    if (point.rms >= floor) {
      if (start < 0) start = point.t
    } else if (start >= 0) {
      raw.push({ start, end: point.t })
      start = -1
    }
  }
  const last = series[series.length - 1]
  if (start >= 0 && last) raw.push({ start, end: last.t })
  const merged: AudioPhrase[] = []
  for (const phrase of raw) {
    const previous = merged[merged.length - 1]
    if (previous && phrase.start - previous.end < 0.14) previous.end = phrase.end
    else merged.push({ ...phrase })
  }
  return merged.filter((phrase) => phrase.end - phrase.start >= 0.1)
}

/**
 * Which syllables belong in each loud stretch.
 *
 * Taking the loudest bumps in the whole file and calling them the next word
 * shifts every later word onto the wrong mouth. Phrases are filled in order,
 * and a phrase is cut on a comma or a period when the audio also pauses.
 */
function assignPhrases(
  phrases: AudioPhrase[],
  count: number,
  breaks: Set<number>,
): number[] {
  const total = phrases.reduce((sum, phrase) => sum + (phrase.end - phrase.start), 0)
  const rate = total / Math.max(1, count)
  const phraseCount = phrases.length
  const inf = 1e12
  const cost = Array.from({ length: phraseCount + 1 }, () => Array<number>(count + 1).fill(inf))
  const from = Array.from({ length: phraseCount + 1 }, () => Array<number | null>(count + 1).fill(null))
  cost[0][0] = 0
  for (let phraseIndex = 0; phraseIndex < phraseCount; phraseIndex += 1) {
    const duration = phrases[phraseIndex].end - phrases[phraseIndex].start
    for (let taken = 0; taken <= count; taken += 1) {
      if (cost[phraseIndex][taken] >= inf) continue
      for (let size = 1; size <= count - taken; size += 1) {
        const phrasesLeft = phraseCount - (phraseIndex + 1)
        const syllablesLeft = count - (taken + size)
        if (syllablesLeft < phrasesLeft) continue
        const end = taken + size
        let add = (size * rate - duration) ** 2
        if (end !== count && !breaks.has(end)) add += 0.08
        if (cost[phraseIndex][taken] + add < cost[phraseIndex + 1][end]) {
          cost[phraseIndex + 1][end] = cost[phraseIndex][taken] + add
          from[phraseIndex + 1][end] = taken
        }
      }
    }
  }
  const ends: number[] = []
  if (cost[phraseCount][count] < inf) {
    let cursor = count
    for (let phraseIndex = phraseCount; phraseIndex > 0; phraseIndex -= 1) {
      ends.push(cursor)
      cursor = from[phraseIndex][cursor] ?? 0
    }
    ends.reverse()
    return ends
  }
  // No punctuation fit. Give every phrase at least one syllable, in order.
  const fallback: number[] = []
  let used = 0
  let voicedLeft = total
  for (let phraseIndex = 0; phraseIndex < phraseCount; phraseIndex += 1) {
    const duration = phrases[phraseIndex].end - phrases[phraseIndex].start
    const phrasesLeft = phraseCount - phraseIndex
    const syllablesLeft = count - used
    const size =
      phraseIndex === phraseCount - 1
        ? syllablesLeft
        : Math.max(1, Math.min(syllablesLeft - (phrasesLeft - 1), Math.round((duration / voicedLeft) * syllablesLeft)))
    used += size
    voicedLeft -= duration
    fallback.push(used)
  }
  return fallback
}

function pushCue(cues: Array<[number, MouthStateId]>, time: number, state: MouthStateId): void {
  const at = Math.max(0, Math.round(time * 1000) / 1000)
  const last = cues[cues.length - 1]
  if (last && (last[1] === state || at <= last[0])) return
  cues.push([at, state])
}

/**
 * Timed mouth pictures for one utterance.
 *
 * Returns null when the text has no Chinese syllables, so the caller can
 * leave the audio-only path alone. Silence in the recording closes the mouth
 * even when two syllables are far apart on the page.
 */
export function mouthCues(
  text: string,
  samples: Float32Array,
  sampleRate: number,
): Array<[number, MouthStateId]> | null {
  const { syllables, breaks } = spoken(text)
  if (!syllables.length || sampleRate <= 0 || !samples.length) return null
  const phrases = audioPhrases(rmsSeries(samples, sampleRate))
  if (!phrases.length) return [[0, 'rest']]
  const ends = assignPhrases(phrases, syllables.length, breaks)
  const cues: Array<[number, MouthStateId]> = []
  pushCue(cues, 0, 'rest')
  let cursor = 0
  for (let phraseIndex = 0; phraseIndex < phrases.length; phraseIndex += 1) {
    const phrase = phrases[phraseIndex]
    const end = ends[phraseIndex] ?? cursor
    const group = syllables.slice(cursor, end)
    cursor = end
    if (!phrase || !group.length) continue
    const slot = (phrase.end - phrase.start) / group.length
    for (let index = 0; index < group.length; index += 1) {
      const syllable = group[index]
      if (!syllable) continue
      const center = phrase.start + (index + VOWEL_PLACE) * slot
      const at = Math.max(0, center - FADE_LEAD)
      const prev = index > 0 ? group[index - 1] : undefined
      // 看看 is the same final twice. The close sits after the first vowel
      // and before the second, so the mouth does not stay parked.
      if (
        prev &&
        prev.final === syllable.final &&
        syllable.vowel !== 'rest' &&
        !syllable.attack &&
        slot > 0.15
      ) {
        pushCue(cues, center - slot + 0.045, 'rest')
      }
      if (syllable.attack && syllable.attack !== syllable.vowel && slot > 0.09) {
        pushCue(cues, Math.max(0, at - 0.04), syllable.attack)
        pushCue(cues, at, syllable.vowel)
      } else {
        pushCue(cues, at, syllable.vowel)
      }
    }
    pushCue(cues, Math.max(0, phrase.end - REST_LEAD), 'rest')
  }
  return cues
}

/** Middle of each syllable, when that vowel's picture should already be up. */
export function syllableMarks(
  text: string,
  samples: Float32Array,
  sampleRate: number,
): Array<{ text: string; vowel: MouthStateId; at: number }> {
  const { syllables, breaks } = spoken(text)
  if (!syllables.length || sampleRate <= 0 || !samples.length) return []
  const phrases = audioPhrases(rmsSeries(samples, sampleRate))
  if (!phrases.length) return []
  const ends = assignPhrases(phrases, syllables.length, breaks)
  const marks: Array<{ text: string; vowel: MouthStateId; at: number }> = []
  let cursor = 0
  for (let phraseIndex = 0; phraseIndex < phrases.length; phraseIndex += 1) {
    const phrase = phrases[phraseIndex]
    const end = ends[phraseIndex] ?? cursor
    const group = syllables.slice(cursor, end)
    cursor = end
    if (!phrase || !group.length) continue
    const slot = (phrase.end - phrase.start) / group.length
    for (let index = 0; index < group.length; index += 1) {
      const syllable = group[index]
      if (!syllable) continue
      marks.push({
        text: syllable.text,
        vowel: syllable.vowel,
        at: phrase.start + (index + 0.45) * slot,
      })
    }
  }
  return marks
}

export function mouthStateAt(cues: Array<[number, MouthStateId]>, time: number): MouthStateId {
  let state: MouthStateId = 'rest'
  for (const [at, id] of cues) {
    if (time >= at) state = id
    else break
  }
  return state
}

/**
 * A mouth shape the existing classifier will read as `state`.
 * Roundness stays 0, so this never selects the circle picture.
 */
export function shapeForSpeechState(state: MouthStateId, level: number): MouthShape {
  if (state === 'rest') return { ...REST_SHAPE, level }
  if (state === 'open') {
    return {
      viseme: 'wide',
      openness: 0.86,
      width: 0.1,
      roundness: 0,
      teeth: 0.15,
      level,
    }
  }
  if (state === 'round' || state === 'purse') {
    return {
      viseme: 'round',
      openness: state === 'purse' ? 0.28 : 0.4,
      width: -0.3,
      roundness: 0.95,
      teeth: 0,
      level,
    }
  }
  return {
    viseme: 'teeth',
    openness: 0.32,
    width: 0.16,
    roundness: 0,
    teeth: 0.95,
    level,
  }
}
