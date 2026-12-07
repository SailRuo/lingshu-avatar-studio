import type { ProviderConfig } from '../../types/provider'
import { ellipseBox, expressionAreas, type ExpressionAreas } from './expressionGeometry'
import { checkBlush, checkSmile, type ExpressionCheck } from './expressionChecks'
import { repaintArea } from './repaint'
import type { Ellipse, FaceRig } from './types'

export type { ExpressionCheck }

export type ExpressionKind = 'smile' | 'shy'

/**
 * Two ways to say the same thing. The model is good at the mouth and the blush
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
}

export interface GenerateExpressionOptions {
  rest: HTMLCanvasElement
  rig: FaceRig
  kind: ExpressionKind
  provider: ProviderConfig
  apiKey: string
  model?: string
  signal?: AbortSignal
  onAttempt?: (attempt: number, note?: string) => void
}

export interface GeneratedExpression {
  /** The whole picture, with only the expression area repainted. */
  canvas: HTMLCanvasElement
  check: ExpressionCheck
}

function regionTargets(kind: ExpressionKind, areas: ExpressionAreas): Ellipse[] {
  return kind === 'smile' ? [areas.mouth] : areas.cheeks
}

/** Centre and width of the crop, generous enough for the model to keep context. */
function cropSpan(kind: ExpressionKind, areas: ExpressionAreas, rig: FaceRig): { x: number; y: number; width: number } {
  if (kind === 'smile') {
    const box = ellipseBox(areas.mouth)
    return {
      x: areas.mouth.cx,
      y: areas.mouth.cy,
      width: Math.max(box.w * 2, 0.55 * rig.body.faceScale),
    }
  }
  const xs = areas.cheeks.flatMap((cheek) => [cheek.cx - cheek.rx, cheek.cx + cheek.rx])
  const ys = areas.cheeks.map((cheek) => cheek.cy)
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: ys.reduce((a, b) => a + b, 0) / Math.max(1, ys.length),
    width: (Math.max(...xs) - Math.min(...xs)) * 1.35,
  }
}

export async function generateExpression(options: GenerateExpressionOptions): Promise<GeneratedExpression> {
  const { rest, rig, kind, provider } = options
  const areas = expressionAreas(rig)
  const result = await repaintArea({
    rest,
    targets: regionTargets(kind, areas),
    span: cropSpan(kind, areas, rig),
    provider,
    apiKey: options.apiKey,
    model: options.model,
    prompts: PROMPTS[kind],
    signal: options.signal,
    onAttempt: options.onAttempt,
    accept: (_, resultPixels, basePixels) =>
      kind === 'smile'
        ? checkSmile(basePixels, resultPixels, areas.mouth)
        : checkBlush(basePixels, resultPixels, areas.cheeks),
  })
  return { canvas: result.canvas, check: result.check }
}
