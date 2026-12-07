import type { ProviderConfig } from '../../types/provider'
import { ellipseBox, expressionAreas } from './expressionGeometry'
import { checkMouthFrame } from './expressionChecks'
import { MOUTH_FRAMES, type MouthFrameId, type MouthFrameSpec } from './mouthFrames'
import { repaintArea } from './repaint'
import type { FaceRig } from './types'

export interface GeneratedMouthFrame {
  id: MouthFrameId
  open: number
  canvas: HTMLCanvasElement
}

export interface MouthFrameFailure {
  id: MouthFrameId
  message: string
}

export interface GenerateMouthStatesOptions {
  rest: HTMLCanvasElement
  rig: FaceRig
  provider: ProviderConfig
  apiKey: string
  model?: string
  signal?: AbortSignal
  /** Called before each picture, 1-based. */
  onProgress?: (index: number, total: number, frame: MouthFrameSpec) => void
  onAttempt?: (frame: MouthFrameSpec, attempt: number, note?: string) => void
}

export interface GeneratedMouthStates {
  frames: GeneratedMouthFrame[]
  failures: MouthFrameFailure[]
}

/**
 * The jaw stays where it is. A jaw-drop instruction floats the mouth onto the
 * chin, which is exactly the artefact these prompts are written to avoid.
 */
const STILL =
  'Do not drop the chin, do not move the jawline, do not show the tongue. Keep the nose, eyes, cheeks, ears, hair, line weight and background exactly as they are. ' +
  'Keep the lips the same colour and lightness as in the picture. Do not paint darker, redder, or purple lipstick; only the mouth opening changes. ' +
  '下巴不要下移、下颌线不要动、不要吐舌头；鼻子、眼睛、脸颊、耳朵、头发、线条粗细和背景完全不变。' +
  '嘴唇颜色和深浅保持原图，不要涂深、不要改成紫红或更红的唇妆，只改变嘴的张开。'

const PROMPTS: Record<MouthFrameId, string[]> = {
  mouthSmall: [
    'Open these lips just a little for quiet speech: a short row of upper teeth with a thin dark opening under them, clearly wider than tall. ' +
      STILL,
    'Part the closed lips slightly: a narrow gap showing a little of the upper teeth and a dark line under them. Everything else stays as it is. ' +
      '让闭着的双唇微微分开：一条窄缝，露出少量上牙，下面一条深色细线；其它一切保持原样。',
  ],
  mouthMid: [
    'Open the mouth for the vowel a at a normal speaking volume: the opening is wider than tall, the upper teeth show, and a dark mouth interior sits under them. Natural speech, not a shout. ' +
      STILL,
    'Part the lips into a clear speaking opening: oval, wider than tall, upper teeth and a dark interior visible. Change nothing else. ' +
      '把双唇张开成一个清楚说话的口型：椭圆形、横向多于纵向，露出上牙和深色口腔；其它地方不改。',
  ],
  mouthWide: [
    'Open the mouth wide as in a loud "ah": the opening is clearly taller than the previous speaking mouth, with the upper teeth and a dark interior visible. Not a scream, no tongue. ' +
      STILL,
    'Open the mouth fully for a strong vowel: a wide, tall opening with upper teeth and dark interior, lips stretched to the sides. Everything else unchanged. ' +
      '把嘴张到最大发音的口型：明显更高更宽，露出上牙和深色口腔，嘴角向两侧拉开；其它部分不变。',
  ],
}

/** How much more of the mouth must read as open, per picture. */
const MIN_GROWTH: Record<MouthFrameId, number> = {
  mouthSmall: 0.012,
  mouthMid: 0.03,
  mouthWide: 0.05,
}

/**
 * Makes three speaking mouths with the image model, one call each. A picture
 * that fails its check twice is reported and skipped; the runtime blends
 * whatever pictures exist.
 */
export async function generateMouthStates(options: GenerateMouthStatesOptions): Promise<GeneratedMouthStates> {
  const { rest, rig, provider } = options
  const areas = expressionAreas(rig)
  const box = ellipseBox(areas.mouth)
  const span = {
    x: areas.mouth.cx,
    y: areas.mouth.cy,
    width: Math.max(box.w * 2.1, 0.55 * rig.body.faceScale),
  }
  const frames: GeneratedMouthFrame[] = []
  const failures: MouthFrameFailure[] = []
  for (const [index, frame] of MOUTH_FRAMES.entries()) {
    options.onProgress?.(index + 1, MOUTH_FRAMES.length, frame)
    try {
      const result = await repaintArea({
        rest,
        targets: [areas.mouth],
        span,
        provider,
        apiKey: options.apiKey,
        model: options.model,
        prompts: PROMPTS[frame.id],
        signal: options.signal,
        onAttempt: (attempt, note) => options.onAttempt?.(frame, attempt, note),
        accept: (_, resultPixels, basePixels) =>
          checkMouthFrame(basePixels, resultPixels, areas.mouth, MIN_GROWTH[frame.id]),
      })
      frames.push({ id: frame.id, open: frame.open, canvas: result.canvas })
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      failures.push({
        id: frame.id,
        message: raw.replace(/^模型生成的图没有通过检查：/, ''),
      })
    }
  }
  return { frames, failures }
}
