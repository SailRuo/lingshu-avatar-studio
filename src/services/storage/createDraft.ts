import type { FaceRig, MouthColors } from '../face25d/types'
import type { FaceShapes } from '../face25d/rig'
import type { ExpressionKind } from '../face25d/expressionGeometry'
import type { HairMembership } from '../face25d/derive/hairWeights'
import { getPlatform, isNativeRuntime } from '../platform/bridge'
import { getDb } from './db'

const DRAFT_KEY = 'create-from-image-draft'
const LEGACY_BROWSER_KEY = 'lingshu-avatar-studio.create-draft.v1'

export type CreateDraftStep = 1 | 2 | 3 | 4 | 5 | 6
export type CreateDraftClosedSource = 'generated' | 'procedural' | 'uploaded' | 'sample'
export type CreateDraftEditTab = 'face' | 'hair' | 'colors' | 'image'

/** In-progress create flow, kept so the user can leave step 2+ and come back. */
export interface CreateImageDraft {
  savedAt: number
  step: CreateDraftStep
  shapes: FaceShapes | null
  neckY: number | null
  bottomY: number | null
  /** Serialized HairMembership bytes. */
  hairMember: number[] | null
  colorOverrides: Partial<MouthColors>
  isPhoto: boolean
  editTab: CreateDraftEditTab
  name: string
  description: string
  greeting: string
  closedSource: CreateDraftClosedSource | null
  closedFor: string
  background: string
  note: string
  rebuildingId?: string
  work: Blob
  source?: Blob
  closed?: Blob
  /** Model-made expression pictures, one per kind. */
  expressions?: Partial<Record<ExpressionKind, Blob>>
  tunedRig?: FaceRig
}

/** JSON form stored in SQLite settings / IndexedDB / localStorage. */
interface SerializedCreateDraft {
  savedAt: number
  step: CreateDraftStep
  shapes: FaceShapes | null
  neckY: number | null
  bottomY: number | null
  hairMember: number[] | null
  colorOverrides: Partial<MouthColors>
  isPhoto: boolean
  editTab: CreateDraftEditTab
  name: string
  description: string
  greeting: string
  closedSource: CreateDraftClosedSource | null
  closedFor: string
  background: string
  note: string
  rebuildingId?: string
  workB64: string
  sourceB64?: string
  closedB64?: string
  expressionB64?: Partial<Record<ExpressionKind, string>>
  tunedRig?: FaceRig
}

function nativeDatabase() {
  if (!isNativeRuntime()) return undefined
  return getPlatform().db
}

function plain<T>(value: T): T {
  return value == null ? value : (JSON.parse(JSON.stringify(value)) as T)
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64ToBlob(base64: string, mime = 'image/png'): Blob {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

async function serialize(draft: CreateImageDraft): Promise<string> {
  const payload: SerializedCreateDraft = {
    savedAt: draft.savedAt,
    step: draft.step,
    shapes: plain(draft.shapes),
    neckY: draft.neckY,
    bottomY: draft.bottomY,
    hairMember: draft.hairMember ? [...draft.hairMember] : null,
    colorOverrides: plain(draft.colorOverrides ?? {}),
    isPhoto: draft.isPhoto,
    editTab: draft.editTab,
    name: String(draft.name ?? ''),
    description: String(draft.description ?? ''),
    greeting: String(draft.greeting ?? ''),
    closedSource: draft.closedSource,
    closedFor: String(draft.closedFor ?? ''),
    background: String(draft.background ?? ''),
    note: String(draft.note ?? ''),
    rebuildingId: draft.rebuildingId,
    workB64: await blobToBase64(draft.work),
    sourceB64: draft.source ? await blobToBase64(draft.source) : undefined,
    closedB64: draft.closed ? await blobToBase64(draft.closed) : undefined,
    expressionB64: draft.expressions
      ? Object.fromEntries(
          await Promise.all(
            Object.entries(draft.expressions).map(async ([kind, blob]) => [kind, await blobToBase64(blob)]),
          ),
        )
      : undefined,
    tunedRig: draft.tunedRig ? plain(draft.tunedRig) : undefined,
  }
  return JSON.stringify(payload)
}

function deserialize(raw: string | null): CreateImageDraft | null {
  if (!raw) return null
  try {
    const data = JSON.parse(raw) as SerializedCreateDraft
    if (!data?.workB64 || typeof data.workB64 !== 'string') return null
    return {
      savedAt: data.savedAt,
      step: data.step,
      shapes: data.shapes ?? null,
      neckY: data.neckY ?? null,
      bottomY: data.bottomY ?? null,
      hairMember: data.hairMember ?? null,
      colorOverrides: data.colorOverrides ?? {},
      isPhoto: Boolean(data.isPhoto),
      editTab: data.editTab ?? 'face',
      name: data.name ?? '',
      description: data.description ?? '',
      greeting: data.greeting ?? '',
      closedSource: data.closedSource ?? null,
      closedFor: data.closedFor ?? '',
      background: data.background ?? '',
      note: data.note ?? '',
      rebuildingId: data.rebuildingId,
      work: base64ToBlob(data.workB64),
      source: data.sourceB64 ? base64ToBlob(data.sourceB64) : undefined,
      closed: data.closedB64 ? base64ToBlob(data.closedB64) : undefined,
      expressions: data.expressionB64
        ? Object.fromEntries(
            Object.entries(data.expressionB64).map(([kind, value]) => [kind, base64ToBlob(value)]),
          )
        : undefined,
      tunedRig: data.tunedRig,
    }
  } catch {
    return null
  }
}

export async function loadCreateDraft(): Promise<CreateImageDraft | null> {
  const database = nativeDatabase()
  if (database) return deserialize(await database.settings.get(DRAFT_KEY))

  const db = await getDb()
  const row = await db.get('settings', DRAFT_KEY)
  if (typeof row?.value === 'string') {
    const draft = deserialize(row.value)
    if (draft) return draft
  }
  // Older mistaken Blob-object writes, or a localStorage fallback.
  return deserialize(typeof localStorage !== 'undefined' ? localStorage.getItem(LEGACY_BROWSER_KEY) : null)
}

export async function saveCreateDraft(draft: CreateImageDraft): Promise<void> {
  const raw = await serialize(draft)
  const database = nativeDatabase()
  if (database) {
    await database.settings.set(DRAFT_KEY, raw)
    return
  }
  const db = await getDb()
  await db.put('settings', { key: DRAFT_KEY, value: raw })
  if (typeof localStorage !== 'undefined') localStorage.removeItem(LEGACY_BROWSER_KEY)
}

export async function clearCreateDraft(): Promise<void> {
  const database = nativeDatabase()
  if (database) {
    await database.settings.set(DRAFT_KEY, '')
    return
  }
  const db = await getDb()
  await db.delete('settings', DRAFT_KEY)
  if (typeof localStorage !== 'undefined') localStorage.removeItem(LEGACY_BROWSER_KEY)
}

export function hairMemberToArray(member: HairMembership | null): number[] | null {
  return member ? Array.from(member) : null
}

export function hairMemberFromArray(values: number[] | null): HairMembership | null {
  return values ? Uint8Array.from(values) : null
}

const DRAFT_STEP_LABEL: Record<CreateDraftStep, string> = {
  1: '选图',
  2: '确认五官',
  3: '表情',
  4: '闭眼图',
  5: '试说话',
  6: '保存',
}

/** Card shown in the character library for an unfinished create flow. */
export interface CreateDraftMeta {
  savedAt: number
  step: CreateDraftStep
  stepLabel: string
  name: string
  thumbnailUrl: string
}

export async function loadCreateDraftMeta(): Promise<CreateDraftMeta | null> {
  const draft = await loadCreateDraft()
  if (!draft) return null
  return {
    savedAt: draft.savedAt,
    step: draft.step,
    stepLabel: DRAFT_STEP_LABEL[draft.step] ?? `步骤 ${draft.step}`,
    name: draft.name.trim() || '未完成的草稿',
    thumbnailUrl: URL.createObjectURL(draft.work),
  }
}
