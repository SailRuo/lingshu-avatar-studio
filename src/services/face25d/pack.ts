import { z } from 'zod'
import type {
  ClosedEyesSource,
  FaceCharacterRecord,
  FaceLayerId,
  FaceManifest,
} from '../../types/character'
import type { Persona } from '../../types/persona'
import { newId } from '../id'
import { faceRigSchema } from './rig'
import type { FaceRig } from './types'

export const FACE_PIPELINE_VERSION = 'face25d-1'

const FACE_FILES: Record<FaceLayerId, string> = {
  rest: 'layers/rest.png',
  restClosed: 'layers/restClosed.png',
  source: 'layers/source.png',
}

export const faceManifestSchema = z.object({
  format: z.literal('lingshu-avatar'),
  formatVersion: z.literal(2),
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
    pipelineVersion: z.string(),
  }),
  files: z.object({
    rest: z.string(),
    restClosed: z.string(),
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
  source?: Blob
  thumbnail?: Blob
  closedEyes: ClosedEyesSource
  imageProviderId?: string
  imageModel?: string
  /** Rebuilding an existing character: keep its id, so it is replaced rather than duplicated. */
  replaces?: { id: string; createdAt: number }
}

export function buildFaceRecord(input: FaceRecordInput): FaceCharacterRecord {
  const id = input.replaces?.id ?? newId('chr')
  const now = Date.now()
  const createdAt = input.replaces?.createdAt ?? now
  const name = input.name.trim() || '未命名角色'
  const manifest: FaceManifest = {
    format: 'lingshu-avatar',
    formatVersion: 2,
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
      pipelineVersion: FACE_PIPELINE_VERSION,
    },
    files: {
      rest: FACE_FILES.rest,
      restClosed: FACE_FILES.restClosed,
      source: input.source ? FACE_FILES.source : undefined,
      persona: 'persona.json',
      thumbnail: input.thumbnail ? 'thumbnail.png' : undefined,
    },
  }
  const layers: FaceCharacterRecord['layers'] = { rest: input.rest, restClosed: input.restClosed }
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

export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('图片编码失败'))), 'image/png'),
  )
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
