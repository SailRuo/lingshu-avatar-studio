import type { ProviderConfig } from '../../types/provider'
import {
  expressionAreas,
  expressionTargets,
  type ExpressionAreas,
  type ExpressionKind,
} from './expressionGeometry'
import { checkBlush, checkChanged, checkMouthFrame, checkSmile, type ExpressionCheck } from './expressionChecks'
import { repaintArea, type RepaintOptions } from './repaint'
import type { Ellipse, FaceRig } from './types'

export type { ExpressionKind }
export { EXPRESSION_KINDS, EXPRESSION_LABELS } from './expressionGeometry'

/**
 * Two ways to say the same thing. The model is good at the mouth and the brows
 * and bad at obeying "change nothing else", so each attempt is pasted back
 * through a mask and checked before it is accepted.
 */
const PROMPTS: Record<ExpressionKind, string[]> = {
  smile: [
    'Give the character a gentle closed-mouth smile: lift both mouth corners and curve the closed lips into a soft, warm smile. ' +
      'The mouth stays closed, no teeth. Keep the exact art style, line weight, skin colour, eyes, eyebrows, nose, hair, face shape, lighting and background unchanged. ' +
      '让这个角色露出温柔的闭嘴微笑：嘴角上扬、双唇弯成浅笑弧线，嘴不要张开、不要露牙齿；画风、线条粗细、肤色、眼睛、眉毛、鼻子、头发、脸型、光影和背景完全不变。',
    'Curve the closed mouth into a clear but gentle smile with both corners raised. Change nothing else in the picture. ' +
      '把闭着的嘴改成明显但温柔的微笑，两边嘴角都上扬；画面其它部分一律不改。',
  ],
  shy: [
    'Add soft pink blush to both cheeks, as on a shy anime character: two warm, airbrushed pink patches just under the eyes, fading into the skin. ' +
      'Keep the exact art style, line weight, skin colour, eyes, mouth, hair, face shape and background unchanged. ' +
      '只在两边脸颊加上柔和的粉色腮红（害羞的动漫腮红）：眼睛下方两团暖粉色晕染，自然融入肤色；画风、线条、肤色、眼睛、嘴、头发、脸型和背景完全不变。',
    'Paint two pink blush patches on the cheeks only, with soft edges that match the art style. Change nothing else. ' +
      '只在双颊画上粉色腮红，边缘柔和并与画风一致；其它地方不改。',
  ],
  surprise: [
    'Give the character a surprised look: raise both eyebrows and open the mouth into a small round "oh". ' +
      'Do not change the eyes, nose, hair, face shape, art style, line weight, skin colour or background. ' +
      '让这个角色露出惊讶的表情：两道眉毛上扬，嘴张成一个小小的圆形「哦」；眼睛、鼻子、头发、脸型、画风、线条粗细、肤色和背景不变。',
    'Lift the eyebrows and part the lips into a small oval opening, as if the character just heard something unexpected. Everything else stays as it is. ' +
      '把眉毛抬高，双唇微微张成小椭圆，像刚听到意外的事；其它一切保持原样。',
  ],
  sad: [
    'Give the character a sad look: lower both mouth corners into a small closed frown and tilt the inner ends of both eyebrows upward. ' +
      'Keep the eyes, nose, hair, face shape, art style, line weight, skin colour and background unchanged. ' +
      '让这个角色露出难过的表情：两边嘴角下垂成小小的闭口撇嘴，两道眉毛内侧向上挑；眼睛、鼻子、头发、脸型、画风、线条粗细、肤色和背景不变。',
    'Turn the closed mouth into a small downturned line and raise the inner ends of the eyebrows, as on a character about to cry. Change nothing else. ' +
      '把闭着的嘴改成微微向下的弧线，眉毛内侧上挑，像快要哭出来；其它地方不改。',
  ],
  angry: [
    'Give the character an angry look: pull the inner ends of both eyebrows down into a frown and press the closed mouth into a tense, slightly downturned line. ' +
      'Keep the eyes, nose, hair, face shape, art style, line weight, skin colour and background unchanged. ' +
      '让这个角色露出生气的表情：两道眉毛内侧下压成皱眉，闭着的嘴抿成一条紧绷、微微向下的线；眼睛、鼻子、头发、脸型、画风、线条粗细、肤色和背景不变。',
    'Frown with both eyebrows angled down towards the nose and tighten the closed mouth, as on a character holding back anger. Everything else stays as it is. ' +
      '眉毛朝鼻梁方向下压，闭着的嘴收紧，像在忍着怒气；其它一切保持原样。',
  ],
}

/** The prompt a kind starts from; the user may edit it before generating. */
export function defaultPrompt(kind: ExpressionKind): string {
  return PROMPTS[kind][0]
}

export interface GenerateExpressionOptions {
  rest: HTMLCanvasElement
  rig: FaceRig
  kind: ExpressionKind
  provider: ProviderConfig
  apiKey: string
  model?: string
  /** Replaces the built-in prompts; a failed check is then reported instead of retried. */
  prompt?: string
  signal?: AbortSignal
  onAttempt?: (attempt: number, note?: string) => void
}

export interface GeneratedExpression {
  /** The whole picture, with only the expression area repainted. */
  canvas: HTMLCanvasElement
  check: ExpressionCheck
}

/** Centre and width of the crop, generous enough for the model to keep context. */
function cropSpan(targets: Ellipse[], rig: FaceRig): { x: number; y: number; width: number } {
  const xs = targets.flatMap((target) => [target.cx - target.rx, target.cx + target.rx])
  const ys = targets.flatMap((target) => [target.cy - target.ry, target.cy + target.ry])
  const width = Math.max(...xs) - Math.min(...xs)
  const height = Math.max(...ys) - Math.min(...ys)
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
    // The crop is never taller than it is wide, so a tall area needs the width.
    width: Math.max(width * 1.6, height * 1.75, 0.55 * rig.body.faceScale),
  }
}

function accept(kind: ExpressionKind, areas: ExpressionAreas): RepaintOptions['accept'] {
  return (_, resultPixels, basePixels) => {
    if (kind === 'smile') return checkSmile(basePixels, resultPixels, areas.mouth)
    if (kind === 'shy') return checkBlush(basePixels, resultPixels, areas.cheeks)
    if (kind === 'surprise') return checkMouthFrame(basePixels, resultPixels, areas.mouth, 0.02)
    return checkChanged(basePixels, resultPixels, expressionTargets(kind, areas), '表情几乎没变')
  }
}

export async function generateExpression(options: GenerateExpressionOptions): Promise<GeneratedExpression> {
  const { rest, rig, kind, provider } = options
  const areas = expressionAreas(rig)
  const targets = expressionTargets(kind, areas)
  const custom = options.prompt?.trim()
  const result = await repaintArea({
    rest,
    targets,
    span: cropSpan(targets, rig),
    provider,
    apiKey: options.apiKey,
    model: options.model,
    prompts: custom ? [custom] : PROMPTS[kind],
    signal: options.signal,
    onAttempt: options.onAttempt,
    accept: accept(kind, areas),
  })
  return { canvas: result.canvas, check: result.check }
}
