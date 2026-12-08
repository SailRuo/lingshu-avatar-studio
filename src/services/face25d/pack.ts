import { z } from 'zod'
import type {
  ClosedEyesSource,
  FaceCharacterRecord,
  FaceLayerId,
  FaceManifest,
} from '../../types/character'
import type { Persona } from '../../types/persona'
import { newId } from '../id'
import { EXPRESSION_KINDS, type ExpressionKind } from './expressionGeometry'
import { faceRigSchema } from './rig'
import type { MouthFrameId } from './mouthFrames'
import type { FaceRig } from './types'

export const FACE_PIPELINE_VERSION = 'face25d-3'

const FACE_FILES: Record<FaceLayerId, string> = {
  rest: 'layers/rest.png',
  restClosed: 'layers/restClosed.png',
  smile: 'layers/smile.png',
  shy: 'layers/shy.png',
  surprise: 'layers/surprise.png',
  sad: 'layers/sad.png',
  angry: 'layers/angry.png',
  mouthSmall: 'layers/mouthSmall.png',
  mouthMid: 'layers/mouthMid.png',
  mouthWide: 'layers/mouthWide.png',
  source: 'layers/source.png',
}

const MOUTH_LAYERS: MouthFrameId[] = ['mouthSmall', 'mouthMid', 'mouthWide']

/** Kinds a record could carry before the surprise, sad and angry layers existed. */
const OLD_KINDS: ExpressionKind[] = ['smile', 'shy']

const expressionSourceSchema = z.enum(['generated', 'procedural'])

export const faceManifestSchema = z.object({
  format: z.literal('lingshu-avatar'),
  formatVersion: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  kind: z.literal('face25d'),
  tier: z.literal('face25d'),
  id: z.string(),
  name: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  face: faceRigSchema,
  provenance: z.object({
    closedEyes: z.enum(['generated', 'procedural', 'uploaded', 'sample']),
    imageProviderId: z.string().optional(),
    imageModel: z.string().optional(),
    expressions: z
      .object({
        smile: expressionSourceSchema,
        shy: expressionSourceSchema,
        surprise: expressionSourceSchema,
        sad: expressionSourceSchema,
        angry: expressionSourceSchema,
      })
      .partial()
      .optional(),
    mouth: expressionSourceSchema.optional(),
    pipelineVersion: z.string(),
  }),
  files: z.object({
    rest: z.string(),
    restClosed: z.string(),
    smile: z.string().optional(),
    shy: z.string().optional(),
    surprise: z.string().optional(),
    sad: z.string().optional(),
    angry: z.string().optional(),
    mouthSmall: z.string().optional(),
    mouthMid: z.string().optional(),
    mouthWide: z.string().optional(),
    source: z.string().optional(),
    persona: z.string(),
    thumbnail: z.string().optional(),
  }),
})

export function parseFaceManifest(value: unknown): FaceManifest {
  return faceManifestSchema.parse(value) as FaceManifest
}

export interface FaceRecordInput {
  name: string
  rig: FaceRig
  persona: Persona
  rest: Blob
  restClosed: Blob
  /** Model-made expression pictures, when the character already has them. */
  expressions?: Partial<Record<ExpressionKind, Blob>>
  /** Model-made speaking mouths, when the character already has them. */
  mouths?: Partial<Record<MouthFrameId, Blob>>
  source?: Blob
  thumbnail?: Blob
  closedEyes: ClosedEyesSource
  imageProviderId?: string
  imageModel?: string
  /** Rebuilding an existing character: keep its id, so it is replaced rather than duplicated. */
  replaces?: { id: string; createdAt: number }
}

/** The format version a set of pictures needs. */
function versionFor(
  expressions: Partial<Record<ExpressionKind, Blob>> | undefined,
  mouths: Partial<Record<MouthFrameId, Blob>> | undefined,
): FaceManifest['formatVersion'] {
  const kinds = EXPRESSION_KINDS.filter((kind) => expressions?.[kind])
  const hasMouths = MOUTH_LAYERS.some((layer) => Boolean(mouths?.[layer]))
  if (kinds.some((kind) => !OLD_KINDS.includes(kind))) return 5
  if (hasMouths) return 4
  return kinds.length ? 3 : 2
}

export function buildFaceRecord(input: FaceRecordInput): FaceCharacterRecord {
  const id = input.replaces?.id ?? newId('chr')
  const now = Date.now()
  const createdAt = input.replaces?.createdAt ?? now
  const name = input.name.trim() || '未命名角色'
  const kinds = EXPRESSION_KINDS.filter((kind) => input.expressions?.[kind])
  const hasMouths = MOUTH_LAYERS.some((layer) => Boolean(input.mouths?.[layer]))
  const manifest: FaceManifest = {
    format: 'lingshu-avatar',
    formatVersion: versionFor(input.expressions, input.mouths),
    kind: 'face25d',
    tier: 'face25d',
    id,
    name,
    createdAt,
    updatedAt: now,
    face: input.rig,
    provenance: {
      closedEyes: input.closedEyes,
      imageProviderId: input.imageProviderId,
      imageModel: input.imageModel,
      expressions: kinds.length ? Object.fromEntries(kinds.map((kind) => [kind, 'generated'])) : undefined,
      mouth: hasMouths ? 'generated' : undefined,
      pipelineVersion: FACE_PIPELINE_VERSION,
    },
    files: {
      rest: FACE_FILES.rest,
      restClosed: FACE_FILES.restClosed,
      smile: kinds.includes('smile') ? FACE_FILES.smile : undefined,
      shy: kinds.includes('shy') ? FACE_FILES.shy : undefined,
      surprise: kinds.includes('surprise') ? FACE_FILES.surprise : undefined,
      sad: kinds.includes('sad') ? FACE_FILES.sad : undefined,
      angry: kinds.includes('angry') ? FACE_FILES.angry : undefined,
      mouthSmall: input.mouths?.mouthSmall ? FACE_FILES.mouthSmall : undefined,
      mouthMid: input.mouths?.mouthMid ? FACE_FILES.mouthMid : undefined,
      mouthWide: input.mouths?.mouthWide ? FACE_FILES.mouthWide : undefined,
      source: input.source ? FACE_FILES.source : undefined,
      persona: 'persona.json',
      thumbnail: input.thumbnail ? 'thumbnail.png' : undefined,
    },
  }
  const layers: FaceCharacterRecord['layers'] = { rest: input.rest, restClosed: input.restClosed }
  for (const kind of kinds) layers[kind] = input.expressions![kind]
  for (const layer of MOUTH_LAYERS) {
    const blob = input.mouths?.[layer]
    if (blob) layers[layer] = blob
  }
  if (input.source) layers.source = input.source
  return {
    id,
    name,
    manifest,
    rig: {},
    persona: { ...input.persona, displayName: name },
    layers,
    thumbnail: input.thumbnail,
    createdAt,
    updatedAt: now,
  }
}

/**
 * Adds (or replaces) the model-made expression pictures of a saved character.
 * The manifest only grows; the rest of the record is left as it was.
 */
export function withExpressionLayers(
  record: FaceCharacterRecord,
  art: Partial<Record<ExpressionKind, Blob>>,
): FaceCharacterRecord {
  const layers = { ...record.layers }
  const files = { ...record.manifest.files }
  const expressions = { ...record.manifest.provenance.expressions }
  let added = false
  for (const kind of EXPRESSION_KINDS) {
    const blob = art[kind]
    if (!blob) continue
    layers[kind] = blob
    files[kind] = FACE_FILES[kind]
    expressions[kind] = 'generated'
    added = true
  }
  if (!added) return record
  const now = Date.now()
  return {
    ...record,
    layers,
    manifest: {
      ...record.manifest,
      formatVersion: versionFor(layers, layers),
      updatedAt: now,
      files,
      provenance: { ...record.manifest.provenance, expressions },
    },
    updatedAt: now,
  }
}

/**
 * Adds (or replaces) the model-made speaking mouths of a saved character. The
 * mode is left to the player, so the pictures can be stored without being used.
 */
export function withMouthLayers(
  record: FaceCharacterRecord,
  art: Partial<Record<MouthFrameId, Blob>>,
): FaceCharacterRecord {
  const layers = { ...record.layers }
  const files = { ...record.manifest.files }
  let added = false
  for (const layer of MOUTH_LAYERS) {
    const blob = art[layer]
    if (!blob) continue
    layers[layer] = blob
    files[layer] = FACE_FILES[layer]
    added = true
  }
  if (!added) return record
  const now = Date.now()
  return {
    ...record,
    layers,
    manifest: {
      ...record.manifest,
      formatVersion: Math.max(record.manifest.formatVersion, 4) as FaceManifest['formatVersion'],
      updatedAt: now,
      files,
      provenance: { ...record.manifest.provenance, mouth: 'generated' },
    },
    updatedAt: now,
  }
}

/** Unpacked files of a face character package, keyed by path inside the ZIP. */
export function faceRecordFromFiles(
  files: Record<string, Uint8Array>,
  readJson: (path: string) => unknown,
): FaceCharacterRecord {
  const manifest = parseFaceManifest(readJson('manifest.json'))
  const persona = readJson(manifest.files.persona) as Persona
  const png = (path: string | undefined) => {
    const data = path ? files[path] : undefined
    return data ? new Blob([data.slice()], { type: 'image/png' }) : undefined
  }
  const rest = png(manifest.files.rest)
  const restClosed = png(manifest.files.restClosed)
  if (!rest || !restClosed) throw new Error('角色包缺少原图或闭眼图。')
  const id = newId('chr')
  const now = Date.now()
  const layers: FaceCharacterRecord['layers'] = { rest, restClosed }
  for (const kind of EXPRESSION_KINDS) {
    const art = png(manifest.files[kind])
    if (art) layers[kind] = art
  }
  for (const layer of MOUTH_LAYERS) {
    const mouth = png(manifest.files[layer])
    if (mouth) layers[layer] = mouth
  }
  const source = png(manifest.files.source)
  if (source) layers.source = source
  return {
    id,
    name: manifest.name,
    manifest: { ...manifest, id, updatedAt: now },
    rig: {},
    persona,
    layers,
    thumbnail: png(manifest.files.thumbnail),
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * Encodes a canvas as PNG. WebKit occasionally resolves the callback with an
 * empty blob under memory pressure, which used to be stored as a picture with
 * no bytes; an empty result is retried once and then reported as a failure.
 */
export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  const encode = () =>
    new Promise<Blob | null>((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'))
  return encode().then(async (first) => {
    if (first && first.size > 0) return first
    const second = await encode()
    if (second && second.size > 0) return second
    throw new Error('图片编码失败（得到空文件）')
  })
}

/** A 3:4 portrait around the head and shoulders, the shape of a character card. */
export function faceThumbnail(image: HTMLCanvasElement, rig: FaceRig, width = 384): HTMLCanvasElement {
  const s = rig.body.faceScale
  const w = Math.min(image.width, image.height * 0.75, 2.6 * s)
  const h = w / 0.75
  const x = Math.min(Math.max(0, rig.body.centerX - w / 2), image.width - w)
  const y = Math.min(Math.max(0, rig.body.neckY - 0.2 * s - h / 2), image.height - h)
  const out = document.createElement('canvas')
  out.width = width
  out.height = Math.round(width / 0.75)
  const ctx = out.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, x, y, w, h, 0, 0, out.width, out.height)
  return out
}

/** Paths inside the ZIP for a face character's pictures. */
export function faceFilePath(layer: string): string {
  return FACE_FILES[layer as FaceLayerId] ?? `layers/${layer}.png`
}
