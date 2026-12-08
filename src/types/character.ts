import type { Persona } from './persona'
import type { ExpressionKind } from '../services/face25d/expressionGeometry'
import type { FaceRig } from '../services/face25d/types'

export interface Point {
  x: number
  y: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type CharacterTier = 'full' | 'layered-lite' | 'portrait-plus' | 'portrait'

export type LayerId =
  | 'hairBack'
  | 'body'
  | 'head'
  | 'headBase'
  | 'face'
  | 'browL'
  | 'browR'
  | 'eyeL'
  | 'eyeR'
  | 'mouth'
  | 'mouthCavity'
  | 'blush'
  | 'hairSide'
  | 'hairFront'
  | 'fx'

export interface LayerDef {
  id: LayerId
  nameZh: string
  z: number
  parent: 'root' | 'body' | 'head'
  pivot: Point
  offset: Point
  size: { w: number; h: number }
  depth: number
  opacity: number
  defaultTexture: string
  textures: Record<string, string>
}

export interface TextureDef {
  file: string
  bbox: Rect
}

export interface CharacterManifest {
  format: 'lingshu-avatar'
  formatVersion: 1
  id: string
  name: string
  createdAt: number
  updatedAt: number
  tier: CharacterTier
  canvas: { width: number; height: number; pivot: Point }
  layerOrder: LayerId[]
  layers: Partial<Record<LayerId, LayerDef>>
  textures: Record<string, TextureDef>
  expressions: unknown[]
  capabilities: {
    layered: boolean
    blink: 'texture' | 'warp' | 'none'
    mouth: 'texture' | 'warp' | 'none'
    hair: boolean
  }
  source?: {
    providerId?: string
    model?: string
    prompt?: string
    seed?: number
    variantMode?: 'mask-edit' | 'instruction-edit' | 'warp' | 'none'
    /** Snapshot of the brief that produced the base image, reused by part redraws. */
    spec?: CharacterSpec
  }
  files: {
    rig: string
    persona: string
    thumbnail?: string
  }
  notes?: string[]
}

/**
 * A character from the older layered pipeline. It is no longer rendered; its
 * layers are only stacked back into one picture to rebuild it.
 */
export interface CharacterRecord {
  id: string
  name: string
  manifest: CharacterManifest
  /** The old layer rig, kept as stored and never read. */
  rig: unknown
  persona: Persona
  layers: Record<string, Blob>
  thumbnail?: Blob
  createdAt: number
  updatedAt: number
}

export type ClosedEyesSource = 'generated' | 'procedural' | 'uploaded' | 'sample'

/** Where an expression picture comes from: an image model, or drawn at runtime. */
export type ExpressionSource = 'generated' | 'procedural'

/**
 * A character made from one picture: the picture, the same picture with the
 * eyes closed, and where the face is in it. Everything else is drawn at runtime.
 */
export interface FaceManifest {
  format: 'lingshu-avatar'
  /**
   * 2: rest + closed eyes. 3: may also carry model-made smile/blush layers.
   * 4: may also carry model-made speaking mouths.
   * 5: may also carry the surprise, sad and angry layers.
   */
  formatVersion: 2 | 3 | 4 | 5
  kind: 'face25d'
  tier: 'face25d'
  id: string
  name: string
  createdAt: number
  updatedAt: number
  face: FaceRig
  provenance: {
    closedEyes: ClosedEyesSource
    imageProviderId?: string
    imageModel?: string
    expressions?: Partial<Record<ExpressionKind, ExpressionSource>>
    /** Model-made speaking mouths, or procedural ones drawn every frame. */
    mouth?: ExpressionSource
    /** Bumped when the derivation changes, so older characters can offer a redo. */
    pipelineVersion: string
  }
  files: {
    rest: string
    restClosed: string
    smile?: string
    shy?: string
    surprise?: string
    sad?: string
    angry?: string
    mouthSmall?: string
    mouthMid?: string
    mouthWide?: string
    source?: string
    persona: string
    thumbnail?: string
  }
}

/** Layer keys of a face character's pictures. */
export type FaceLayerId =
  | 'rest'
  | 'restClosed'
  | ExpressionKind
  | 'mouthSmall'
  | 'mouthMid'
  | 'mouthWide'
  | 'source'

export interface FaceCharacterRecord {
  id: string
  name: string
  manifest: FaceManifest
  /** Unused; kept so the stored row has the same columns as an older layered character. */
  rig: Record<string, never>
  persona: Persona
  layers: Partial<Record<FaceLayerId, Blob>>
  thumbnail?: Blob
  createdAt: number
  updatedAt: number
}

export type AnyCharacterRecord = CharacterRecord | FaceCharacterRecord
export type AnyCharacterTier = CharacterTier | 'face25d'

export function isFaceRecord(record: AnyCharacterRecord): record is FaceCharacterRecord {
  return record.manifest.formatVersion >= 2
}

export interface CharacterMeta {
  id: string
  name: string
  tier: AnyCharacterTier
  thumbnailUrl?: string
  updatedAt: number
}

export interface CharacterSpec {
  name: string
  description: string
  style: string
  hair: string
  eyes: string
  outfit: string
  palette: string
  aspect: '2:3' | '1:1' | '3:4'
  seed?: number
}
