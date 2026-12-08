<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ArrowLeft, ArrowRight, Check, ImageUp, LoaderCircle, Music, Play, RotateCcw, Save, Square, Wand2 } from 'lucide-vue-next'
import BaseButton from '../components/ui/BaseButton.vue'
import Modal from '../components/ui/Modal.vue'
import FaceStage from '../components/stage/FaceStage.vue'
import LandmarkEditor from '../components/create/LandmarkEditor.vue'
import HairBrush from '../components/create/HairBrush.vue'
import TextToImage from '../components/create/TextToImage.vue'
import { isFaceRecord, type CharacterRecord, type CharacterSpec } from '../types/character'
import { composeLegacyCanvas } from '../services/storage/legacy'
import { useProviderStore } from '../stores/useProviderStore'
import { useCharacterStore } from '../stores/useCharacterStore'
import { useUiStore } from '../stores/useUiStore'
import { defaultPersona } from '../services/agent/persona'
import { buildFaceRecord, canvasToPng, faceThumbnail } from '../services/face25d/pack'
import { editImage } from '../services/providers/image'
import { editSizeForProvider } from '../services/providers/imageSizes'
import { userMessageForError } from '../services/providers/http'
import {
  clearCreateDraft,
  hairMemberFromArray,
  hairMemberToArray,
  loadCreateDraft,
  saveCreateDraft,
  type CreateImageDraft,
} from '../services/storage/createDraft'
import { openTrack, sampleTrack, shapeTrack } from '../services/audio/openTrack'
import { detectFaceShapes } from '../services/face25d/detect/mediapipe'
import { detectAnimeShapes } from '../services/face25d/detect/anime'
import { closedEyesFromUpload, generateClosedEyes, proceduralClosedEyes } from '../services/face25d/closedEyes'
import {
  EXPRESSION_KINDS,
  EXPRESSION_LABELS,
  type ExpressionKind,
} from '../services/face25d/expressionGeometry'
import { defaultPrompt, generateExpression } from '../services/face25d/expressionsArt'
import { findHair, foregroundBottom, loadWorkImage } from '../services/face25d/prepare'
import { deriveRig, parseFaceRig, type FaceShapes } from '../services/face25d/rig'
import { refineClickedShapes } from '../services/face25d/detect/animeFit'
import { autoMouthColors } from '../services/face25d/derive/colors'
import { emptyMembership, weightsFromMembership, type HairMembership } from '../services/face25d/derive/hairWeights'
import { parseRgb } from '../services/face25d/pixels'
import type { FaceRig, MouthColors } from '../services/face25d/types'
import type { ExpressionId } from '../services/face25d/runtime/expressions'

type Step = 1 | 2 | 3 | 4 | 5 | 6
type ClosedSource = 'generated' | 'procedural' | 'uploaded' | 'sample'
type EditTab = 'face' | 'hair' | 'colors' | 'image'

const providers = useProviderStore()
const characters = useCharacterStore()
const ui = useUiStore()
const router = useRouter()
const route = useRoute()

const steps: Array<{ id: Step; label: string; detail: string }> = [
  { id: 1, label: '选图', detail: '一张正脸立绘或照片' },
  { id: 2, label: '确认五官', detail: '眼眶、瞳孔、嘴角' },
  { id: 3, label: '表情', detail: '让模型画几种表情' },
  { id: 4, label: '闭眼图', detail: '用来眨眼' },
  { id: 5, label: '试说话', detail: '音频驱动口型' },
  { id: 6, label: '保存', detail: '名字和人设' },
]
const BACKGROUNDS = [
  { id: 'paper', label: '浅色', css: '#f3efe9' },
  { id: 'night', label: '深色', css: '#1b2130' },
  { id: 'sky', label: '渐变', css: 'linear-gradient(180deg, #dfe9f5 0%, #f6efe6 100%)' },
]

const step = ref<Step>(1)
const pickMode = ref<'upload' | 'text'>('upload')
/** The older character being rebuilt; saving replaces it and keeps its persona. */
const rebuilding = shallowRef<CharacterRecord | null>(null)
const busy = ref('')
const note = ref('')
const background = ref(BACKGROUNDS[0].css)

const source = shallowRef<HTMLCanvasElement | null>(null)
const work = shallowRef<HTMLCanvasElement | null>(null)
const workUrl = ref('')
const workPixels = shallowRef<ImageData | null>(null)
const shapes = ref<FaceShapes | null>(null)
const tunedRig = shallowRef<FaceRig | null>(null)
const editTab = ref<EditTab>('face')
/** The face landmarker recognised a real face, so this is a photo rather than a drawing. */
const isPhoto = ref(false)
const neckY = ref<number | null>(null)
const bottomY = ref<number | null>(null)
const hairMember = shallowRef<HairMembership | null>(null)
const hairNote = ref('')
const colorOverrides = ref<Partial<MouthColors>>({})
/** Eye white picked from the picture, `rgb(r, g, b)`. Null keeps the estimate. */
const sclera = ref<string | null>(null)
const pickingSclera = ref(false)

const closed = shallowRef<HTMLCanvasElement | null>(null)
const closedSource = ref<ClosedSource | null>(null)
const closedFor = ref('')
const closedNote = ref('')
const closedUrl = ref('')

/** Model-made expression pictures, one per kind, and the thumbnails shown on the cards. */
const expressionArt = shallowRef<Partial<Record<ExpressionKind, HTMLCanvasElement>>>({})
const expressionUrls = ref<Partial<Record<ExpressionKind, string>>>({})
const expressionBusy = ref<'' | ExpressionKind>('')
const expressionNote = ref('')
/** The kind whose prompt is being edited, with the text in the dialog. */
const promptDraft = ref<{ kind: ExpressionKind; text: string } | null>(null)
const promptTitle = computed(() =>
  promptDraft.value ? `生成「${EXPRESSION_LABELS[promptDraft.value.kind]}」` : '',
)
const promptText = computed({
  get: () => promptDraft.value?.text ?? '',
  set: (text: string) => {
    if (promptDraft.value) promptDraft.value = { ...promptDraft.value, text }
  },
})

const previewOpen = ref(0)
const previewZoom = ref(1)
const previewPan = ref({ x: 0, y: 0 })
const previewPanning = ref(false)
const previewPanLast = ref<{ x: number; y: number } | null>(null)
const previewStageEl = ref<HTMLElement | null>(null)
const stage = ref<InstanceType<typeof FaceStage> | null>(null)

function resetPreviewView(): void {
  previewZoom.value = 1
  previewPan.value = { x: 0, y: 0 }
}

function onPreviewWheel(event: WheelEvent): void {
  if (!rig.value) return
  const el = previewStageEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const mx = event.clientX - rect.left
  const my = event.clientY - rect.top
  const prev = previewZoom.value
  const next = Math.min(4, Math.max(1, prev * (event.deltaY > 0 ? 1 / 1.12 : 1.12)))
  if (next === prev) return
  // Keep the point under the cursor still while zooming.
  const cx = (mx - previewPan.value.x) / prev
  const cy = (my - previewPan.value.y) / prev
  previewZoom.value = next
  if (next <= 1) {
    previewPan.value = { x: 0, y: 0 }
    return
  }
  previewPan.value = {
    x: mx - cx * next,
    y: my - cy * next,
  }
}

function onPreviewPointerDown(event: PointerEvent): void {
  if (previewZoom.value <= 1 || event.button !== 0) return
  previewPanning.value = true
  previewPanLast.value = { x: event.clientX, y: event.clientY }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onPreviewPointerMove(event: PointerEvent): void {
  if (!previewPanning.value || !previewPanLast.value) return
  previewPan.value = {
    x: previewPan.value.x + (event.clientX - previewPanLast.value.x),
    y: previewPan.value.y + (event.clientY - previewPanLast.value.y),
  }
  previewPanLast.value = { x: event.clientX, y: event.clientY }
}

function onPreviewPointerUp(event: PointerEvent): void {
  if (!previewPanning.value) return
  previewPanning.value = false
  previewPanLast.value = null
  try {
    ;(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId)
  } catch {
    /* already released */
  }
}
const fileInput = ref<HTMLInputElement | null>(null)
const closedInput = ref<HTMLInputElement | null>(null)
const audioInput = ref<HTMLInputElement | null>(null)
let abort: AbortController | null = null

const COLOR_LABELS: Array<{ key: keyof MouthColors; label: string }> = [
  { key: 'line', label: '嘴线' },
  { key: 'deep', label: '口腔深处' },
  { key: 'inner', label: '口腔' },
  { key: 'tongue', label: '舌头' },
  { key: 'teeth', label: '牙齿' },
]

const baseRig = computed<FaceRig | null>(() => {
  if (tunedRig.value) return tunedRig.value
  const canvas = work.value
  if (!shapes.value || !canvas) return null
  const colors = workPixels.value ? autoMouthColors(workPixels.value, shapes.value.eyes, shapes.value.mouth) : {}
  return deriveRig(shapes.value, canvas.width, canvas.height, colors)
})

/** The derived rig with what the user set by hand on top. */
const rig = computed<FaceRig | null>(() => {
  const base = baseRig.value
  if (!base) return null
  const next: FaceRig = {
    ...base,
    body: {
      ...base.body,
      neckY: neckY.value ?? base.body.neckY,
      bottomY: bottomY.value ?? base.body.bottomY,
    },
    mouth: { ...base.mouth, colors: { ...base.mouth.colors, ...colorOverrides.value } },
    sclera: sclera.value ?? undefined,
  }
  if (hairMember.value) next.hairWeights = weightsFromMembership(next, hairMember.value)
  return next
})
const eyesKey = computed(() => JSON.stringify(shapes.value?.eyes ?? null))
const closedStale = computed(() => Boolean(closed.value) && closedSource.value !== 'uploaded' && closedFor.value !== eyesKey.value)

/** A picture the image model made from the uploaded one, waiting to be adopted. */
const editedCanvas = shallowRef<HTMLCanvasElement | null>(null)
const editedUrl = ref('')
/** Free-form instruction for the image model; the buttons below only fill it. */
const editPrompt = ref('')

/** The image provider that can repaint a picture, when one is configured. */
const imageEditor = computed(() => {
  const provider = providers.roleProvider('image')
  return provider && providers.isRoleReady('image') && provider.supportsEdit ? provider : undefined
})

const RESTYLE_PROMPTS: Record<'anime' | 'retouch', string> = {
  anime:
    'Redraw this picture as a 2.5D anime key visual of the same character: same face, pose, outfit, hairstyle and framing, clean cel shading, crisp line art, soft even lighting, plain light background. ' +
    'Do not add or remove characters or props. ' +
    '把这张图重画成同一角色的二次元立绘：脸、姿势、服装、发型和构图保持一致，干净的赛璐璐上色、清晰的线稿、柔和均匀的光，浅色干净背景；不要增加或删除角色与道具。',
  retouch:
    'Keep the character, the art style and the framing exactly the same. Only tidy the picture: remove clutter and stains in the background, repair small blemishes, fill in parts cut off at the edges. ' +
    'Do not change the face. ' +
    '人物、画风和构图完全不变，只做清理：去掉背景里的杂物和污渍、修补小瑕疵、把被边缘裁掉的部位补全，脸保持原样。',
}

function setWork(canvas: HTMLCanvasElement): void {
  work.value = canvas
  workUrl.value = canvas.toDataURL('image/png')
  workPixels.value = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height)
}

function setClosed(canvas: HTMLCanvasElement, from: ClosedSource): void {
  closed.value = canvas
  closedSource.value = from
  closedFor.value = eyesKey.value
  closedUrl.value = canvas.toDataURL('image/png')
}

function setExpressionArt(kind: ExpressionKind, canvas: HTMLCanvasElement): void {
  const current = rig.value
  expressionArt.value = { ...expressionArt.value, [kind]: canvas }
  expressionUrls.value = {
    ...expressionUrls.value,
    [kind]: (current ? faceThumbnail(canvas, current) : canvas).toDataURL('image/png'),
  }
}

/** Smile and blush are drawn when the model made none; the rest needs a picture. */
function expressionReady(kind: ExpressionKind): boolean {
  return kind === 'smile' || kind === 'shy' || Boolean(expressionArt.value[kind])
}

function resetCharacter(): void {
  abort?.abort()
  stopAudio()
  shapes.value = null
  tunedRig.value = null
  editTab.value = 'face'
  isPhoto.value = false
  neckY.value = null
  bottomY.value = null
  hairMember.value = null
  hairNote.value = ''
  colorOverrides.value = {}
  sclera.value = null
  pickingSclera.value = false
  closed.value = null
  closedSource.value = null
  closedFor.value = ''
  closedUrl.value = ''
  closedNote.value = ''
  note.value = ''
  expressionArt.value = {}
  expressionUrls.value = {}
  expressionBusy.value = ''
  expressionNote.value = ''
  promptDraft.value = null
  editedCanvas.value = null
  editedUrl.value = ''
  editPrompt.value = ''
}

async function pickFile(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  ;(event.target as HTMLInputElement).value = ''
  if (file) await loadImage(file)
}

async function onDrop(event: DragEvent): Promise<void> {
  const file = event.dataTransfer?.files?.[0]
  if (file?.type.startsWith('image/')) await loadImage(file)
}

async function loadImage(file: Blob): Promise<void> {
  resetCharacter()
  await clearCreateDraft()
  draftHint.value = ''
  busy.value = '正在读取图片…'
  try {
    const canvas = await loadWorkImage(file)
    source.value = canvas
    setWork(canvas)
    bottomY.value = foregroundBottom(canvas)
    step.value = 2
    busy.value = '正在识别五官…'
    const found = await findFaceShapes(canvas)
    if (found.shapes) {
      isPhoto.value = found.photo
      shapes.value = found.shapes
    }
    note.value = found.note
  } catch (err) {
    note.value = err instanceof Error ? err.message : '图片读取失败'
  } finally {
    busy.value = ''
  }
}

interface FoundShapes {
  shapes: FaceShapes | null
  photo: boolean
  note: string
}

/**
 * Both models look at the picture. Drawn eyes go to the anime model, whose
 * lids follow the drawing; a real face goes to MediaPipe. The anime result
 * then gets the iris and mouth-line fit.
 */
async function findFaceShapes(canvas: HTMLCanvasElement): Promise<FoundShapes> {
  let animeError = ''
  const [real, drawn] = await Promise.all([
    detectFaceShapes(canvas),
    detectAnimeShapes(canvas).catch((err: unknown) => {
      animeError = err instanceof Error ? err.message : String(err)
      return null
    }),
  ])
  if (real && real.confidence >= 0.6 && !drawn?.drawnEyes) {
    return {
      shapes: { eyes: real.eyes, brows: real.brows, mouth: real.mouth },
      photo: true,
      note: '已自动找到五官，请放大检查一下，再看右边预览里眼睛跟随鼠标是否自然。',
    }
  }
  if (!drawn) {
    const why = animeError ? `二次元五官模型没能运行（${animeError}）` : '没有认出脸'
    return { shapes: null, photo: false, note: `${why}，请按提示点 10 下。` }
  }
  const rough: FaceShapes = { eyes: drawn.eyes, brows: drawn.brows, mouth: drawn.mouth }
  const { shapes: fitted, changed } = workPixels.value
    ? refineClickedShapes(workPixels.value, rough)
    : { shapes: rough, changed: [] }
  const check = drawn.confidence >= 0.6 ? '放大检查一下，有偏差就拖动修正。' : '有几处不太确定，请仔细检查，不对就拖动修正。'
  return { shapes: fitted, photo: false, note: ['已用二次元五官模型找到眼睛和嘴', ...changed].join('，') + `。${check}` }
}

async function onGenerated(image: Blob, spec: CharacterSpec): Promise<void> {
  if (spec.name.trim()) name.value = spec.name.trim()
  description.value = spec.description.trim()
  await loadImage(image)
}

async function startRebuild(id: string): Promise<void> {
  const found = await characters.get(id)
  if (!found || isFaceRecord(found)) return
  rebuilding.value = found
  name.value = found.name
  description.value = found.persona.background
  greeting.value = found.persona.greeting
  const picture = await composeLegacyCanvas(found)
  await loadImage(await canvasToPng(picture))
  note.value = `正在重做「${found.name}」，保存后会替换旧版，人设保留。${note.value}`
}

const wizardCardEl = ref<HTMLElement | null>(null)
const previewEl = ref<HTMLElement | null>(null)
let panelResize: ResizeObserver | null = null

function syncWizardHeight(): void {
  const card = wizardCardEl.value
  const preview = previewEl.value
  if (!card || !preview) return
  if (window.matchMedia('(max-width: 960px)').matches) {
    card.style.height = ''
    card.style.overflow = ''
    return
  }
  card.style.height = `${Math.round(preview.getBoundingClientRect().height)}px`
  card.style.overflow = 'hidden'
}

const draftSaving = ref(false)
const draftHint = ref('')

async function saveDraft(): Promise<void> {
  if (!work.value || step.value < 2 || draftSaving.value) return
  draftSaving.value = true
  try {
    const workBlob = await canvasToPng(work.value)
    const sourceBlob =
      source.value && source.value !== work.value ? await canvasToPng(source.value) : undefined
    const closedBlob = closed.value ? await canvasToPng(closed.value) : undefined
    const expressions: Partial<Record<ExpressionKind, Blob>> = {}
    for (const kind of EXPRESSION_KINDS) {
      const canvas = expressionArt.value[kind]
      if (canvas) expressions[kind] = await canvasToPng(canvas)
    }
    const draft: CreateImageDraft = {
      savedAt: Date.now(),
      step: step.value,
      shapes: shapes.value,
      neckY: neckY.value,
      bottomY: bottomY.value,
      hairMember: hairMemberToArray(hairMember.value),
      colorOverrides: { ...colorOverrides.value },
      isPhoto: isPhoto.value,
      editTab: editTab.value,
      name: name.value,
      description: description.value,
      greeting: greeting.value,
      closedSource: closedSource.value,
      closedFor: closedFor.value,
      background: background.value,
      note: note.value,
      rebuildingId: rebuilding.value?.id,
      work: workBlob,
      source: sourceBlob,
      closed: closedBlob,
      expressions: Object.keys(expressions).length ? expressions : undefined,
      tunedRig: tunedRig.value ?? undefined,
    }
    await saveCreateDraft(draft)
    draftHint.value = '草稿已保存，下次打开创建页可以继续。'
    ui.notify('草稿已保存', 'success')
  } catch (err) {
    ui.notify(userMessageForError(err), 'error')
  } finally {
    draftSaving.value = false
  }
}

async function restoreDraft(draft: CreateImageDraft): Promise<void> {
  busy.value = '正在恢复草稿…'
  try {
    resetCharacter()
    const workCanvas = await loadWorkImage(draft.work)
    source.value = draft.source ? await loadWorkImage(draft.source) : workCanvas
    setWork(workCanvas)
    shapes.value = draft.shapes
    tunedRig.value = draft.tunedRig ?? null
    neckY.value = draft.neckY
    bottomY.value = draft.bottomY
    hairMember.value = hairMemberFromArray(draft.hairMember)
    colorOverrides.value = { ...draft.colorOverrides }
    isPhoto.value = draft.isPhoto
    editTab.value = draft.editTab
    name.value = draft.name
    description.value = draft.description
    greeting.value = draft.greeting
    background.value = draft.background
    note.value = draft.note || '已恢复上次的草稿。'
    if (draft.closed && draft.closedSource) {
      setClosed(await loadWorkImage(draft.closed), draft.closedSource)
      closedFor.value = draft.closedFor
    }
    for (const kind of EXPRESSION_KINDS) {
      const blob = draft.expressions?.[kind]
      if (blob) setExpressionArt(kind, await loadWorkImage(blob))
    }
    if (draft.rebuildingId) {
      const found = await characters.get(draft.rebuildingId)
      rebuilding.value = found && !isFaceRecord(found) ? found : null
    }
    step.value = draft.step >= 2 ? draft.step : 2
    draftHint.value = `草稿恢复于 ${new Date(draft.savedAt).toLocaleString()}`
  } catch (err) {
    note.value = `恢复草稿失败：${userMessageForError(err)}`
  } finally {
    busy.value = ''
    void nextTick(syncWizardHeight)
  }
}

async function discardDraft(): Promise<void> {
  await clearCreateDraft()
  draftHint.value = ''
  ui.notify('草稿已清除', 'success')
}

onMounted(() => {
  const from = route.query.from
  if (typeof from === 'string' && from) void startRebuild(from)
  else {
    void loadCreateDraft().then((draft) => {
      if (!draft || step.value > 1 || work.value) return
      draftHint.value = `有未完成的草稿（${new Date(draft.savedAt).toLocaleString()}）`
      void restoreDraft(draft)
    })
  }
  panelResize = new ResizeObserver(() => syncWizardHeight())
  if (previewEl.value) panelResize.observe(previewEl.value)
  window.addEventListener('resize', syncWizardHeight)
  void nextTick(syncWizardHeight)
})

watch([step, editTab, () => work.value?.width, () => work.value?.height, rig], () => {
  void nextTick(syncWizardHeight)
})

watch(
  () => work.value,
  () => resetPreviewView(),
)

async function loadSample(): Promise<void> {
  resetCharacter()
  await clearCreateDraft()
  draftHint.value = ''
  busy.value = '正在载入示例…'
  try {
    const [rest, restClosed, rigJson] = await Promise.all([
      fetch('/watermelon/rest.png').then((r) => r.blob()),
      fetch('/watermelon/rest-closed.png').then((r) => r.blob()),
      fetch('/watermelon/rig.json').then((r) => r.json()),
    ])
    const tuned = parseFaceRig(rigJson)
    const [open, shut] = await Promise.all([loadWorkImage(rest, tuned.width), loadWorkImage(restClosed, tuned.width)])
    source.value = open
    setWork(open)
    tunedRig.value = tuned
    shapes.value = {
      eyes: [tuned.eyes[0], tuned.eyes[1]],
      brows: [tuned.brows[0], tuned.brows[1]],
      mouth: { left: tuned.mouth.left, right: tuned.mouth.right },
    }
    setClosed(shut, 'sample')
    step.value = 2
    note.value = '示例角色的五官是手工标好的。拖动任何一个点后，会改用自动推算的参数。'
  } catch (err) {
    note.value = err instanceof Error ? err.message : '示例载入失败'
  } finally {
    busy.value = ''
  }
}

function onShapes(value: FaceShapes): void {
  shapes.value = value
  tunedRig.value = null
}

/** Run once on the shapes the ten clicks make. */
function refineClicks(value: FaceShapes): FaceShapes {
  if (!workPixels.value) return value
  const { shapes: refined, changed } = refineClickedShapes(workPixels.value, value)
  note.value = `${changed.join('，')}。放大检查一下，有偏差就拖动修正。`
  return refined
}

async function detectHair(): Promise<void> {
  const current = rig.value
  const canvas = work.value
  if (!current || !canvas) return
  busy.value = '正在找头发…'
  try {
    const found = await findHair(canvas, current, isPhoto.value)
    hairMember.value = found?.member ?? emptyMembership(current)
    hairNote.value = found
      ? `已${found.method}找到头发。青色圈是算作头发的点，橙色越深摆得越多；不对的地方用笔刷改。`
      : '没有自动找到头发，请用笔刷把会飘动的头发刷出来。'
  } finally {
    busy.value = ''
  }
}

function clearHair(): void {
  if (rig.value) hairMember.value = emptyMembership(rig.value)
}

function shake(): void {
  stage.value?.runtime?.shake()
}

const previewExpression = ref<ExpressionId>('neutral')

function toggleExpression(id: ExpressionId): void {
  previewExpression.value = previewExpression.value === id ? 'neutral' : id
  stage.value?.runtime?.setExpression(previewExpression.value)
}

let lookTimer = 0
/** Pushes the gaze into each corner in turn, where a loose iris or a white rim would show. */
function lookCorners(): void {
  const runtime = stage.value?.runtime
  if (!runtime) return
  const corners: Array<[number, number]> = [[-1, 1], [1, 1], [1, -1], [-1, -1], [0, 0]]
  window.clearTimeout(lookTimer)
  const next = (i: number) => {
    runtime.setLookTarget(...corners[i])
    if (i + 1 < corners.length) lookTimer = window.setTimeout(() => next(i + 1), 800)
  }
  next(0)
}

function colorHex(key: keyof MouthColors): string {
  const rgb = parseRgb(rig.value?.mouth.colors[key] ?? '') ?? [0, 0, 0]
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function setColor(key: keyof MouthColors, event: Event): void {
  const rgb = parseRgb((event.target as HTMLInputElement).value)
  if (rgb) colorOverrides.value = { ...colorOverrides.value, [key]: `rgb(${rgb.join(', ')})` }
}

function scleraHex(): string {
  const rgb = parseRgb(sclera.value ?? '') ?? [236, 236, 236]
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function setSclera(event: Event): void {
  const rgb = parseRgb((event.target as HTMLInputElement).value)
  if (rgb) sclera.value = `rgb(${rgb.join(', ')})`
}

function sampleSclera(point: { x: number; y: number }): void {
  const pixels = workPixels.value
  if (!pixels) return
  const x = Math.min(pixels.width - 1, Math.max(0, Math.round(point.x)))
  const y = Math.min(pixels.height - 1, Math.max(0, Math.round(point.y)))
  const o = (y * pixels.width + x) * 4
  const rgb = [pixels.data[o], pixels.data[o + 1], pixels.data[o + 2]]
  sclera.value = `rgb(${rgb.join(', ')})`
  pickingSclera.value = false
}

watch(editTab, (tab) => {
  if (tab === 'hair' && !hairMember.value) void detectHair()
  if (tab === 'colors') previewOpen.value = 0.7
})

function restartClicks(): void {
  shapes.value = null
  tunedRig.value = null
}

async function redetect(): Promise<void> {
  if (!source.value) return
  busy.value = '正在识别五官…'
  try {
    const found = await findFaceShapes(source.value)
    if (found.shapes) {
      isPhoto.value = found.photo
      onShapes(found.shapes)
    }
    note.value = found.note
  } finally {
    busy.value = ''
  }
}

/**
 * Turns, crops or restyles the picture itself, then re-runs the whole setup:
 * the image is the ground truth for every later step, so it has to be redone.
 */
async function applyPicture(canvas: HTMLCanvasElement, noteAfter = ''): Promise<void> {
  await loadImage(await canvasToPng(canvas))
  if (noteAfter) note.value = `${noteAfter}${note.value}`
}

async function rotatePicture(degrees: 90 | -90): Promise<void> {
  const canvas = work.value
  if (!canvas || busy.value) return
  const out = document.createElement('canvas')
  out.width = canvas.height
  out.height = canvas.width
  const ctx = out.getContext('2d')!
  ctx.translate(out.width / 2, out.height / 2)
  ctx.rotate((degrees * Math.PI) / 180)
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2)
  await applyPicture(out, degrees > 0 ? '已把图向右转了 90°。' : '已把图向左转了 90°。')
}

async function cropPicture(aspect: '3:4' | '1:1'): Promise<void> {
  const canvas = work.value
  if (!canvas || busy.value) return
  const ratio = aspect === '3:4' ? 3 / 4 : 1
  let w = canvas.width
  let h = canvas.height
  if (w / h > ratio) w = h * ratio
  else h = w / ratio
  // Centre on the face, so a portrait crop does not slice through the head.
  const body = rig.value?.body
  const cx = body ? body.centerX : canvas.width / 2
  const cy = body ? body.neckY - 0.55 * body.faceScale : canvas.height / 2
  const x = Math.round(Math.min(Math.max(0, cx - w / 2), canvas.width - w))
  const y = Math.round(Math.min(Math.max(0, cy - h / 2), canvas.height - h))
  const out = document.createElement('canvas')
  out.width = Math.round(w)
  out.height = Math.round(h)
  out.getContext('2d')!.drawImage(canvas, x, y, out.width, out.height, 0, 0, out.width, out.height)
  await applyPicture(out, `已裁成 ${aspect}。`)
}

function fillPrompt(kind: 'anime' | 'retouch'): void {
  editPrompt.value = RESTYLE_PROMPTS[kind]
}

async function restylePicture(): Promise<void> {
  const canvas = source.value ?? work.value
  const provider = imageEditor.value
  const prompt = editPrompt.value.trim()
  if (!canvas || !provider || busy.value || !prompt) return
  const apiKey = (await providers.getKey(provider.id)) ?? ''
  if (!apiKey) {
    ui.notify('图像服务商还没有可用的 Key。', 'error')
    return
  }
  editedCanvas.value = null
  editedUrl.value = ''
  busy.value = '正在按你的描述修改图片（通常 20～60 秒）…'
  try {
    const target = editSizeForProvider(provider, canvas.width, canvas.height)
    const result = await editImage({
      provider,
      apiKey,
      modelOverride: providers.roleModel('image') || undefined,
      prompt,
      size: target.size,
      image: await canvasToPng(canvas),
      promptExtend: false,
    })
    const edited = await loadWorkImage(result.blob)
    editedCanvas.value = edited
    editedUrl.value = edited.toDataURL('image/png')
    note.value = '结果在下方：确认没问题再「采用这张」，采用后会重新识别五官。'
  } catch (err) {
    ui.notify(userMessageForError(err), 'error', 6000)
  } finally {
    busy.value = ''
  }
}

async function adoptPicture(): Promise<void> {
  const canvas = editedCanvas.value
  if (!canvas || busy.value) return
  editedCanvas.value = null
  editedUrl.value = ''
  await applyPicture(canvas, '已换成 AI 重绘的图。')
}

function discardPicture(): void {
  editedCanvas.value = null
  editedUrl.value = ''
  note.value = ''
}

function openPrompt(kind: ExpressionKind): void {
  promptDraft.value = { kind, text: defaultPrompt(kind) }
}

/** Repaints one expression area with the image model, using the prompt the user edited. */
async function generateExpressionArt(): Promise<void> {
  const draft = promptDraft.value
  const canvas = work.value
  const current = rig.value
  const provider = imageEditor.value
  if (!draft || !canvas || !current || !provider || expressionBusy.value) return
  const apiKey = (await providers.getKey(provider.id)) ?? ''
  if (!apiKey) {
    ui.notify('图像服务商还没有可用的 Key。', 'error')
    return
  }
  const { kind, text } = draft
  promptDraft.value = null
  expressionBusy.value = kind
  expressionNote.value = `正在生成${EXPRESSION_LABELS[kind]}（通常 10～60 秒）…`
  try {
    const result = await generateExpression({
      rest: canvas,
      rig: current,
      kind,
      provider,
      apiKey,
      model: providers.roleModel('image') || undefined,
      prompt: text,
    })
    setExpressionArt(kind, result.canvas)
    expressionNote.value = `${EXPRESSION_LABELS[kind]}已生成，点卡片可以在右边预览。`
  } catch (err) {
    expressionNote.value = `${EXPRESSION_LABELS[kind]}没生成成功：${userMessageForError(err)}`
    ui.notify(userMessageForError(err), 'error', 6000)
  } finally {
    expressionBusy.value = ''
  }
}

async function goClosedEyes(): Promise<void> {
  if (!rig.value || !work.value || busy.value) return
  step.value = 4
  if (!tunedRig.value && !hairMember.value) await detectHair()
  if (!closed.value || closedStale.value) await makeClosedEyes()
}
async function makeClosedEyes(): Promise<void> {
  const canvas = work.value
  const eyes = shapes.value?.eyes
  const brows = shapes.value?.brows
  if (!canvas || !eyes) return
  const provider = providers.roleProvider('image')
  if (!provider || !providers.isRoleReady('image') || !provider.supportsEdit) {
    setClosed(proceduralClosedEyes(canvas, eyes, brows), 'procedural')
    closedNote.value = '没有可用的图像编辑服务商，先用程序画的闭眼。配好服务商后可以点「重新生成」。'
    return
  }
  abort?.abort()
  abort = new AbortController()
  busy.value = '正在生成闭眼图（通常 10～60 秒）…'
  closedNote.value = ''
  try {
    const apiKey = (await providers.getKey(provider.id)) ?? ''
    const result = await generateClosedEyes({
      rest: canvas,
      eyes,
      brows,
      provider,
      apiKey,
      model: providers.roleModel('image') || undefined,
      signal: abort.signal,
      onAttempt: (attempt, why) => {
        busy.value = attempt > 1 ? `第一次没通过（${why}），换个说法再试…` : busy.value
      },
    })
    setClosed(result.canvas, 'generated')
    closedNote.value = '闭眼图已生成，只替换了眼睛区域。'
  } catch (err) {
    if (abort?.signal.aborted) return
    setClosed(proceduralClosedEyes(canvas, eyes, brows), 'procedural')
    closedNote.value = `生成没成功（${userMessageForError(err)}），已改用程序画的闭眼，可以重试。`
  } finally {
    busy.value = ''
  }
}

function useProcedural(): void {
  if (!work.value || !shapes.value) return
  abort?.abort()
  setClosed(proceduralClosedEyes(work.value, shapes.value.eyes, shapes.value.brows), 'procedural')
  closedNote.value = '已改用程序画的闭眼。'
}

async function pickClosed(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  ;(event.target as HTMLInputElement).value = ''
  if (!file || !work.value) return
  setClosed(await closedEyesFromUpload(file, work.value.width, work.value.height), 'uploaded')
  closedNote.value = '已使用上传的闭眼图。它需要和原图同样构图。'
}

function blinkNow(): void {
  eyesHeld.value = false
  stage.value?.runtime?.setBlinkHold(null)
  stage.value?.runtime?.blink()
}

const eyesHeld = ref(false)
function toggleEyesHeld(): void {
  eyesHeld.value = !eyesHeld.value
  stage.value?.runtime?.setBlinkHold(eyesHeld.value ? 1 : null)
}

// Audio
const audio = shallowRef<HTMLAudioElement | null>(null)
const track = shallowRef<Float32Array | null>(null)
const vowelTrack = shallowRef<Float32Array | null>(null)
const audioName = ref('')
const playing = ref(false)
let audioUrl = ''

async function loadAudio(blob: Blob, name: string): Promise<void> {
  stopAudio()
  busy.value = '正在分析音频…'
  try {
    const ctx = new AudioContext()
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer())
    void ctx.close()
    const mono = decoded.getChannelData(0)
    track.value = openTrack(mono, decoded.sampleRate)
    vowelTrack.value = shapeTrack(mono, decoded.sampleRate)
    if (audioUrl) URL.revokeObjectURL(audioUrl)
    audioUrl = URL.createObjectURL(blob)
    const el = new Audio(audioUrl)
    el.addEventListener('ended', () => {
      playing.value = false
    })
    audio.value = el
    audioName.value = name
  } catch (err) {
    note.value = `音频读取失败：${err instanceof Error ? err.message : ''}`
  } finally {
    busy.value = ''
  }
}

async function useSampleAudio(): Promise<void> {
  const blob = await fetch('/samples/speech.mp3').then((r) => r.blob())
  await loadAudio(blob, '示例：一段 18 秒的中文朗读')
}

async function pickAudio(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  ;(event.target as HTMLInputElement).value = ''
  if (file) await loadAudio(file, file.name)
}

async function play(): Promise<void> {
  const el = audio.value
  const runtime = stage.value?.runtime
  if (!el || !track.value || !runtime) return
  runtime.resetTalk()
  el.currentTime = 0
  await el.play()
  playing.value = true
  runtime.setMouthSource(
    () => (playing.value && track.value ? sampleTrack(track.value, el.currentTime) : 0),
    () => (playing.value && vowelTrack.value ? sampleTrack(vowelTrack.value, el.currentTime) : 0),
  )
}

function stopAudio(): void {
  audio.value?.pause()
  playing.value = false
}

watch(step, (value) => {
  if (value !== 5) stopAudio()
  if (value === 6) note.value = ''
  if (value !== 2) previewOpen.value = 0
  if (value !== 2) editTab.value = 'face'
})

function goStep(target: Step): void {
  if (target === 1) step.value = 1
  else if (target === 2 && work.value) step.value = 2
  else if (target === 3 && rig.value) step.value = 3
  else if (target === 4 && rig.value) void goClosedEyes()
  else if (target === 5 && closed.value) step.value = 5
  else if (target === 6 && closed.value) step.value = 6
}

// Save
const name = ref('')
const description = ref('')
const greeting = ref('')
const saving = ref(false)
const ttsSummary = computed(() => {
  const provider = providers.isRoleReady('tts') ? providers.roleProvider('tts') : undefined
  if (!provider) return '还没有配置语音服务商，角色暂时不会出声。可以先保存，之后在服务商设置里配置。'
  return `用「${provider.label}」${providers.roleVoiceValue() ? `的「${providers.roleVoiceValue()}」` : '的默认音色'}说话，之后可在编辑人设里更换。`
})

async function save(): Promise<void> {
  const current = rig.value
  if (!current || !work.value || !closed.value || !closedSource.value || saving.value) return
  saving.value = true
  try {
    const characterName = name.value.trim() || '未命名角色'
    const tts = providers.isRoleReady('tts') ? providers.roleProvider('tts') : undefined
    const previous = rebuilding.value?.persona
    const persona = previous ? { ...previous, greeting: greeting.value.trim() || previous.greeting } : defaultPersona(
      { name: characterName, description: description.value, style: '', hair: '', eyes: '', outfit: '', palette: '', aspect: '1:1' },
      {
        ...(greeting.value.trim() ? { greeting: greeting.value.trim() } : {}),
        voice: {
          speed: 1,
          providerId: tts?.id,
          model: tts ? providers.roleModel('tts') || undefined : undefined,
          voiceId: tts ? providers.roleVoiceValue() || undefined : undefined,
        },
      },
    )
    const imageProvider = closedSource.value === 'generated' ? providers.roleProvider('image') : undefined
    // Encoded one at a time: WebKit can answer a concurrent PNG encode with an
    // empty blob, which used to be stored as a thumbnail with no bytes.
    const rest = await canvasToPng(work.value)
    const restClosed = await canvasToPng(closed.value)
    const original =
      source.value && source.value !== work.value ? await canvasToPng(source.value) : undefined
    const expressions: Partial<Record<ExpressionKind, Blob>> = {}
    for (const kind of EXPRESSION_KINDS) {
      const canvas = expressionArt.value[kind]
      if (canvas) expressions[kind] = await canvasToPng(canvas)
    }
    const thumbnail = await canvasToPng(faceThumbnail(work.value, current))
    const record = buildFaceRecord({
      name: characterName,
      rig: current,
      persona,
      rest,
      restClosed,
      source: original,
      expressions,
      thumbnail,
      closedEyes: closedSource.value,
      imageProviderId: imageProvider?.id,
      imageModel: imageProvider ? providers.roleModel('image') || undefined : undefined,
      replaces: rebuilding.value ? { id: rebuilding.value.id, createdAt: rebuilding.value.createdAt } : undefined,
    })
    await characters.save(record)
    await clearCreateDraft()
    draftHint.value = ''
    ui.notify('角色已保存', 'success')
    await router.push({ name: 'face-character', params: { id: record.id } })
  } catch (err) {
    note.value = `保存失败：${userMessageForError(err)}`
  } finally {
    saving.value = false
  }
}

onBeforeUnmount(() => {
  abort?.abort()
  stopAudio()
  window.clearTimeout(lookTimer)
  if (audioUrl) URL.revokeObjectURL(audioUrl)
  panelResize?.disconnect()
  panelResize = null
  window.removeEventListener('resize', syncWizardHeight)
})
</script>

<template>
  <div class="create">
    <header class="create-head">
      <div>
        <p class="av-kicker">Image to avatar</p>
        <h1 class="create-title av-title">从一张图做数字人</h1>
        <p class="create-sub">选图 → 确认五官 → 生成表情 → 闭眼图 → 用音频试说话 → 保存后就能聊天</p>
        <p v-if="draftHint" class="draft-hint">
          {{ draftHint }}
          <button type="button" class="draft-link" @click="discardDraft">清除草稿</button>
        </p>
      </div>
      <div class="create-head-actions">
        <BaseButton
          v-if="step >= 2 && work"
          size="sm"
          variant="ghost"
          :loading="draftSaving"
          :disabled="draftSaving || Boolean(busy)"
          @click="saveDraft"
        >
          保存草稿
        </BaseButton>
        <RouterLink to="/" class="back-link"><ArrowLeft :size="14" /> 返回工作室</RouterLink>
      </div>
    </header>

    <nav class="stepper" aria-label="创建步骤">
      <button
        v-for="item in steps"
        :key="item.id"
        type="button"
        class="step"
        :class="{ 'is-current': step === item.id, 'is-done': step > item.id }"
        @click="goStep(item.id)"
      >
        <span class="step-number">
          <Check v-if="step > item.id" :size="12" />
          <template v-else>{{ item.id }}</template>
        </span>
        <span class="step-copy">
          <span class="step-label">{{ item.label }}</span>
          <span class="step-detail">{{ item.detail }}</span>
        </span>
      </button>
    </nav>

    <div class="create-layout">
      <div ref="wizardCardEl" class="wizard-card av-card">
        <p v-if="busy" class="busy"><LoaderCircle :size="14" class="spin" /> {{ busy }}</p>

        <div class="wizard-body">
          <template v-if="step === 1">
            <p v-if="note" class="note">{{ note }}</p>
            <div class="tabs" role="tablist">
              <button type="button" :class="{ 'is-on': pickMode === 'upload' }" @click="pickMode = 'upload'">
                用一张图
              </button>
              <button type="button" :class="{ 'is-on': pickMode === 'text' }" @click="pickMode = 'text'">
                用文字生成
              </button>
            </div>
            <TextToImage v-if="pickMode === 'text'" @generated="onGenerated" />
            <label v-else class="drop" @dragover.prevent @drop.prevent="onDrop">
              <ImageUp :size="28" />
              <span class="drop-title">拖一张图到这里，或点击选择</span>
              <span class="drop-hint">正脸、眼睛睁开、嘴巴闭着的半身像效果最好。二次元立绘和真人照片都可以。</span>
              <input ref="fileInput" type="file" accept="image/*" hidden @change="pickFile" />
            </label>
          </template>

          <template v-else-if="step === 2 && work">
            <div class="tabs" role="tablist">
              <button
                type="button"
                :class="{ 'is-on': editTab === 'face' }"
                :disabled="!shapes"
                @click="editTab = 'face'"
              >
                五官
              </button>
              <button
                type="button"
                :class="{ 'is-on': editTab === 'hair' }"
                :disabled="!shapes"
                @click="editTab = 'hair'"
              >
                头发
              </button>
              <button
                type="button"
                :class="{ 'is-on': editTab === 'colors' }"
                :disabled="!shapes"
                @click="editTab = 'colors'"
              >
                嘴色
              </button>
              <button type="button" :class="{ 'is-on': editTab === 'image' }" @click="editTab = 'image'">
                调整图片
              </button>
            </div>
            <template v-if="editTab === 'hair' && rig">
              <p v-if="hairNote" class="note">{{ hairNote }}</p>
              <HairBrush v-if="hairMember" v-model="hairMember" :image-url="workUrl" :rig="rig" />
              <div class="row-left">
                <BaseButton size="sm" variant="ghost" :disabled="Boolean(busy)" @click="detectHair">重新识别</BaseButton>
                <BaseButton size="sm" variant="ghost" @click="clearHair">全部清空</BaseButton>
                <BaseButton size="sm" variant="ghost" @click="shake">晃一下看看</BaseButton>
              </div>
            </template>
            <template v-else-if="editTab === 'colors' && rig">
              <p class="note">颜色是从图里自动取的。右边预览已经张开嘴，改了立刻能看到。</p>
              <div class="swatch-grid">
                <label v-for="item in COLOR_LABELS" :key="item.key" class="color-field">
                  <input type="color" :value="colorHex(item.key)" @input="setColor(item.key, $event)" />
                  <span>{{ item.label }}</span>
                </label>
              </div>
              <div class="row-left">
                <BaseButton size="sm" variant="ghost" :disabled="!Object.keys(colorOverrides).length" @click="colorOverrides = {}">
                  恢复自动取色
                </BaseButton>
              </div>
            </template>
            <template v-else-if="editTab === 'image'">
              <p class="note">
                这里改的是底图本身：旋转、裁剪，或者用文字描述让生图模型修改这张图。改完会重新识别五官，闭眼图也要重新生成。
              </p>
              <div class="row-left">
                <BaseButton size="sm" :disabled="Boolean(busy)" @click="rotatePicture(-90)">左转 90°</BaseButton>
                <BaseButton size="sm" :disabled="Boolean(busy)" @click="rotatePicture(90)">右转 90°</BaseButton>
                <BaseButton size="sm" :disabled="Boolean(busy)" @click="cropPicture('3:4')">裁成 3:4</BaseButton>
                <BaseButton size="sm" :disabled="Boolean(busy)" @click="cropPicture('1:1')">裁成 1:1</BaseButton>
              </div>
              <div class="prompt-box">
                <textarea
                  v-model="editPrompt"
                  class="av-textarea prompt-input"
                  placeholder="描述想怎么改这张图，例如：把背景换成夜晚的街道，外套改成白色卫衣，脸和姿势保持不变…"
                />
                <div class="preset-row">
                  <span class="preset-label">快捷提示</span>
                  <button type="button" class="preset-chip" @click="fillPrompt('anime')">转成二次元</button>
                  <button type="button" class="preset-chip" @click="fillPrompt('retouch')">清理 / 补全</button>
                </div>
              </div>
              <div class="row-left">
                <BaseButton
                  size="sm"
                  variant="primary"
                  :disabled="Boolean(busy) || !imageEditor || !editPrompt.trim()"
                  @click="restylePicture"
                >
                  <template #icon><Wand2 :size="14" /></template>
                  AI 按描述修改
                </BaseButton>
              </div>
              <p v-if="!imageEditor" class="note">
                文字修改需要配置支持参考图编辑的图像服务商；现在只有旋转和裁剪可用。
              </p>
              <figure v-if="editedUrl" class="edited-picture">
                <img :src="editedUrl" alt="AI 重画的结果" />
                <figcaption>AI 结果：采用后会重新识别五官和头发</figcaption>
                <div class="row-left">
                  <BaseButton size="sm" variant="primary" @click="adoptPicture">采用这张</BaseButton>
                  <BaseButton size="sm" variant="ghost" @click="discardPicture">放弃</BaseButton>
                </div>
              </figure>
            </template>
            <template v-else>
              <p v-if="note" class="note">{{ note }}</p>
              <div v-if="shapes" class="row-left sclera-row">
                <label class="color-field">
                  <input type="color" :value="scleraHex()" @input="setSclera" />
                  <span>眼白</span>
                </label>
                <BaseButton size="sm" :variant="pickingSclera ? 'primary' : 'ghost'" @click="pickingSclera = !pickingSclera">
                  {{ pickingSclera ? '点下面的图取色' : '从原图取色' }}
                </BaseButton>
                <BaseButton v-if="sclera" size="sm" variant="ghost" @click="sclera = null">恢复自动</BaseButton>
              </div>
              <p v-if="pickingSclera" class="note">在下面的原图上点一眼白，右边预览会马上换成这个颜色。</p>
              <LandmarkEditor
                :image-url="workUrl"
                :width="work.width"
                :height="work.height"
                :model-value="shapes"
                :refine="refineClicks"
                :neck-y="rig?.body.neckY"
                :picking="pickingSclera"
                @update:model-value="onShapes"
                @update:neck-y="neckY = $event"
                @pick="sampleSclera"
              />
            </template>
          </template>

          <template v-else-if="step === 3 && work">
            <p class="note">每种表情只重画嘴、眉毛或脸颊，眨眼和说话仍由程序驱动。点卡片可以在右边预览。</p>
            <p v-if="expressionNote" class="note">{{ expressionNote }}</p>
            <p v-if="!imageEditor" class="note">
              表情需要配置支持参考图编辑的图像服务商；现在可以先跳过，保存后在角色页再生成。
            </p>
            <div class="expression-row">
              <figure v-for="kind in EXPRESSION_KINDS" :key="kind" class="expression-card">
                <button
                  type="button"
                  class="expression-pick"
                  :class="{ 'is-on': previewExpression === kind }"
                  :disabled="!expressionUrls[kind]"
                  @click="toggleExpression(kind)"
                >
                  <img v-if="expressionUrls[kind]" :src="expressionUrls[kind]" :alt="EXPRESSION_LABELS[kind]" />
                  <span v-else class="expression-empty">
                    {{ expressionBusy === kind ? '生成中…' : '未生成' }}
                  </span>
                </button>
                <figcaption>{{ EXPRESSION_LABELS[kind] }}</figcaption>
                <BaseButton
                  size="sm"
                  variant="ghost"
                  :disabled="Boolean(expressionBusy) || !imageEditor"
                  @click="openPrompt(kind)"
                >
                  {{ expressionUrls[kind] ? '重新生成' : '生成' }}
                </BaseButton>
              </figure>
            </div>
          </template>

          <template v-else-if="step === 4 && work">
            <p v-if="closedNote" class="note">{{ closedNote }}</p>
            <div class="pair">
              <figure>
                <img :src="workUrl" alt="睁眼" />
                <figcaption>睁眼（原图）</figcaption>
              </figure>
              <figure>
                <img v-if="closedUrl" :src="closedUrl" alt="闭眼" />
                <div v-else class="pair-empty" />
                <figcaption>
                  闭眼
                  <span v-if="closedSource === 'generated'">· 模型生成</span>
                  <span v-else-if="closedSource === 'procedural'">· 程序画的</span>
                  <span v-else-if="closedSource === 'uploaded'">· 上传</span>
                  <span v-else-if="closedSource === 'sample'">· 示例自带</span>
                </figcaption>
              </figure>
            </div>
          </template>

          <template v-else-if="step === 5">
            <p class="note">选一段语音，右边的角色会按声音的大小张嘴，同时眨眼、轻轻晃动，眼睛跟着鼠标走。</p>
            <div class="row-left">
              <BaseButton size="sm" @click="useSampleAudio">
                <template #icon><Music :size="14" /></template>
                用示例音频
              </BaseButton>
              <BaseButton size="sm" @click="audioInput?.click()">
                <template #icon><Music :size="14" /></template>
                选本地音频
              </BaseButton>
              <input ref="audioInput" type="file" accept="audio/*" hidden @change="pickAudio" />
            </div>
            <div v-if="audioName" class="audio-row">
              <span class="audio-name">{{ audioName }}</span>
              <BaseButton v-if="!playing" variant="primary" @click="play">
                <template #icon><Play :size="14" /></template>
                播放
              </BaseButton>
              <BaseButton v-else @click="stopAudio">
                <template #icon><Square :size="14" /></template>
                停止
              </BaseButton>
            </div>
          </template>

          <template v-else-if="step === 6">
            <p v-if="note" class="note">{{ note }}</p>
            <label class="form-field">
              <span class="av-label">名字</span>
              <input v-model="name" class="av-input" maxlength="24" placeholder="例如：小满" />
            </label>
            <label class="form-field">
              <span class="av-label">一句话介绍</span>
              <textarea
                v-model="description"
                class="av-textarea"
                rows="3"
                placeholder="TA 是谁、什么性格、怎么说话。保存后还能在「编辑人设」里细改。"
              />
            </label>
            <label class="form-field">
              <span class="av-label">开场白（可选）</span>
              <input v-model="greeting" class="av-input" placeholder="不填就用「你好，我是……」" />
            </label>
            <p class="voice-line">{{ ttsSummary }}</p>
          </template>
        </div>

        <div class="wizard-foot">
          <div v-if="step === 1" class="row row-end">
            <BaseButton size="sm" variant="ghost" @click="loadSample">用示例角色：抱西瓜</BaseButton>
          </div>
          <div v-else-if="step === 2 && work" class="row">
            <div v-if="editTab === 'face'" class="row-left">
              <BaseButton size="sm" variant="ghost" @click="restartClicks">
                <template #icon><RotateCcw :size="14" /></template>
                重新点选
              </BaseButton>
              <BaseButton size="sm" variant="ghost" @click="redetect">
                <template #icon><Wand2 :size="14" /></template>
                自动识别
              </BaseButton>
            </div>
            <span v-else />
            <BaseButton variant="primary" :disabled="!rig || Boolean(busy)" @click="step = 3">
              下一步：表情
              <ArrowRight :size="14" />
            </BaseButton>
          </div>
          <div v-else-if="step === 3 && work" class="row row-end">
            <BaseButton
              variant="primary"
              :disabled="!rig || Boolean(busy) || Boolean(expressionBusy)"
              @click="goClosedEyes"
            >
              下一步：闭眼图
              <ArrowRight :size="14" />
            </BaseButton>
          </div>
          <div v-else-if="step === 4 && work" class="row">
            <div class="row-left">
              <BaseButton size="sm" variant="ghost" :disabled="Boolean(busy)" @click="makeClosedEyes">重新生成</BaseButton>
              <BaseButton size="sm" variant="ghost" @click="useProcedural">用程序画的</BaseButton>
              <BaseButton size="sm" variant="ghost" @click="closedInput?.click()">上传闭眼图</BaseButton>
              <BaseButton size="sm" variant="ghost" @click="blinkNow">眨一下看看</BaseButton>
              <BaseButton size="sm" :variant="eyesHeld ? 'primary' : 'ghost'" @click="toggleEyesHeld">
                {{ eyesHeld ? '眼睛闭着' : '按住闭眼' }}
              </BaseButton>
              <input ref="closedInput" type="file" accept="image/*" hidden @change="pickClosed" />
            </div>
            <BaseButton variant="primary" :disabled="!closed || Boolean(busy)" @click="step = 5">
              下一步：试说话
              <ArrowRight :size="14" />
            </BaseButton>
          </div>
          <div v-else-if="step === 5" class="row row-end">
            <BaseButton variant="primary" @click="step = 6">
              下一步：保存
              <ArrowRight :size="14" />
            </BaseButton>
          </div>
          <div v-else-if="step === 6" class="row row-end">
            <BaseButton variant="primary" :loading="saving" :disabled="saving" @click="save">
              <template #icon><Save :size="14" /></template>
              保存并开始聊天
            </BaseButton>
          </div>
        </div>
      </div>

      <aside ref="previewEl" class="preview av-card">
        <div class="preview-head">
          <span class="av-kicker">Live preview</span>
          <div class="preview-head-right">
            <button
              v-if="previewZoom > 1"
              type="button"
              class="preview-reset"
              @click="resetPreviewView"
            >
              复位 {{ previewZoom.toFixed(1) }}×
            </button>
            <div class="swatches">
              <button
                v-for="bg in BACKGROUNDS"
                :key="bg.id"
                type="button"
                class="swatch"
                :class="{ 'is-on': background === bg.css }"
                :style="{ background: bg.css }"
                :title="bg.label"
                @click="background = bg.css"
              />
            </div>
          </div>
        </div>
        <div
          ref="previewStageEl"
          class="preview-stage"
          :class="{ 'is-zoomed': previewZoom > 1, 'is-panning': previewPanning }"
          :style="work ? { aspectRatio: `${work.width} / ${work.height}` } : undefined"
          @wheel.prevent="onPreviewWheel"
          @pointerdown="onPreviewPointerDown"
          @pointermove="onPreviewPointerMove"
          @pointerup="onPreviewPointerUp"
          @pointercancel="onPreviewPointerUp"
          @dblclick="resetPreviewView"
        >
          <div
            class="preview-zoom"
            :style="{
              transform: `translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})`,
            }"
          >
            <FaceStage
              v-if="rig && work"
              ref="stage"
              :rig="rig"
              :rest="work"
              :rest-closed="closed ?? work"
              :art="expressionArt"
              :background="background"
              :mouth-open="previewOpen"
              :auto-blink="Boolean(closed)"
            />
            <p v-else class="preview-empty">选好图、标好五官后，这里会实时显示效果。</p>
          </div>
        </div>
        <label v-if="step === 2 && rig" class="slider">
          张嘴预览
          <input v-model.number="previewOpen" type="range" min="0" max="1" step="0.01" />
        </label>
        <div v-if="rig" class="preview-actions">
          <BaseButton size="sm" variant="ghost" @click="lookCorners">看四角</BaseButton>
          <BaseButton size="sm" variant="ghost" @click="shake">晃一下</BaseButton>
          <BaseButton size="sm" variant="ghost" @click="blinkNow">眨一下</BaseButton>
          <BaseButton size="sm" :variant="eyesHeld ? 'primary' : 'ghost'" @click="toggleEyesHeld">
            {{ eyesHeld ? '眼睛闭着' : '闭眼' }}
          </BaseButton>
          <BaseButton
            v-for="kind in EXPRESSION_KINDS"
            :key="kind"
            size="sm"
            :variant="previewExpression === kind ? 'secondary' : 'ghost'"
            :disabled="!expressionReady(kind)"
            @click="toggleExpression(kind)"
          >
            {{ EXPRESSION_LABELS[kind] }}
          </BaseButton>
        </div>
        <p v-if="rig" class="preview-hint">滚轮放大，放大后可拖动；双击复位。点「看四角」检查瞳孔。</p>
      </aside>
    </div>

    <Modal :open="Boolean(promptDraft)" :title="promptTitle" width="560px" @close="promptDraft = null">
      <label class="form-field">
        <span class="av-label">提示词</span>
        <textarea v-model="promptText" class="av-textarea" rows="7" />
      </label>
      <p class="note">只重画这个表情对应的区域，其它部分会保持原样。</p>
      <template #footer>
        <BaseButton size="sm" @click="promptDraft = null">取消</BaseButton>
        <BaseButton size="sm" variant="primary" :disabled="!promptText.trim()" @click="generateExpressionArt">
          生成
        </BaseButton>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.create {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.create-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
}

.create-head-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.draft-hint {
  margin-top: 8px;
  color: var(--av-accent-strong);
  font-size: 12px;
}

.draft-link {
  margin-left: 8px;
  border: 0;
  background: none;
  color: var(--av-muted);
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
}

.create-title {
  font-size: clamp(30px, 4vw, 44px);
  margin: 6px 0 8px;
}

.create-sub {
  color: var(--av-muted);
  font-size: 13px;
}

.back-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--av-muted);
  font-size: 12px;
}

.stepper {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 8px;
  min-width: 0;
}

.create-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(320px, 1fr);
  gap: 22px;
  align-items: start;
}

.step {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px;
  border-radius: 12px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--av-muted);
  text-align: left;
  cursor: pointer;
}

.step.is-current {
  border-color: var(--av-border-strong);
  background: var(--av-panel-raised);
  color: var(--av-text);
}

.step.is-done {
  color: var(--av-text-soft);
}

.step-number {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 1px solid var(--av-border-strong);
  font-size: 11px;
  flex-shrink: 0;
}

.step.is-current .step-number {
  border-color: var(--av-accent);
  color: var(--av-accent-strong);
}

.step-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.step-label {
  font-size: 12px;
  font-weight: 600;
}

.step-detail {
  font-size: 11px;
  color: var(--av-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wizard-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 20px;
  overflow: hidden;
}

.wizard-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.wizard-body > .tabs,
.wizard-body > .note,
.wizard-body > .row-left,
.wizard-body > .swatch-grid,
.wizard-body > .prompt-box,
.wizard-body > .pair,
.wizard-body > .form-field,
.wizard-body > .voice-line,
.wizard-body > .audio-row,
.wizard-body > .drop {
  flex-shrink: 0;
}

.wizard-foot {
  flex-shrink: 0;
}

.busy {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--av-accent-strong);
  font-size: 13px;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.note {
  color: var(--av-text-soft);
  font-size: 13px;
  line-height: 1.6;
}

.drop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 48px 20px;
  border: 1px dashed var(--av-border-strong);
  border-radius: var(--av-radius);
  color: var(--av-text-soft);
  text-align: center;
  cursor: pointer;
}

.drop:hover {
  border-color: var(--av-accent);
}

.drop-title {
  font-size: 15px;
  color: var(--av-text);
}

.drop-hint {
  font-size: 12px;
  color: var(--av-muted);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.tabs {
  display: inline-flex;
  align-self: flex-start;
  border: 1px solid var(--av-border-strong);
  border-radius: 999px;
  overflow: hidden;
}

.tabs button {
  padding: 6px 16px;
  border: 0;
  background: transparent;
  color: var(--av-muted);
  font-size: 12px;
  cursor: pointer;
}

.tabs button.is-on {
  background: var(--av-accent-soft);
  color: var(--av-accent-strong);
}

.swatch-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}

.color-field {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--av-text-soft);
}

.color-field input {
  width: 52px;
  height: 36px;
  padding: 0;
  border: 1px solid var(--av-border-strong);
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
}

.preview-actions {
  display: flex;
  gap: 8px;
}

.row-end {
  justify-content: flex-end;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.voice-line {
  color: var(--av-muted);
  font-size: 12px;
  line-height: 1.6;
}

.row-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.prompt-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.prompt-input {
  min-height: 84px;
  resize: vertical;
  font-size: 13px;
  line-height: 1.7;
}

.preset-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.preset-label {
  color: var(--av-faint);
  font-size: 11px;
  letter-spacing: 0.08em;
}

.preset-chip {
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px dashed var(--av-border-strong);
  background: transparent;
  color: var(--av-muted);
  font-size: 12px;
  transition: color 140ms ease, border-color 140ms ease, background 140ms ease;
}

.preset-chip:hover {
  color: var(--av-accent);
  border-color: rgba(224, 164, 92, 0.45);
  background: var(--av-accent-soft);
}

.pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.expression-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.expression-card {
  flex: 0 0 132px;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.expression-card figcaption {
  color: var(--av-text-soft);
  font-size: 12px;
  text-align: center;
}

.expression-pick {
  padding: 0;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  border: 1px solid var(--av-border);
  border-radius: var(--av-radius);
  background: rgba(255, 255, 255, 0.02);
  cursor: pointer;
}

.expression-pick.is-on {
  border-color: var(--av-accent);
}

.expression-pick:disabled {
  cursor: default;
}

.expression-pick img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.expression-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--av-faint);
  font-size: 11px;
}

.pair figure {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pair img,
.pair-empty {
  width: 100%;
  aspect-ratio: 1;
  object-fit: contain;
  border-radius: var(--av-radius-sm);
  background: #f3efe9;
}

.pair figcaption {
  color: var(--av-muted);
  font-size: 12px;
}

.edited-picture {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.edited-picture img {
  width: 100%;
  max-height: 320px;
  object-fit: contain;
  border-radius: var(--av-radius-sm);
  background: #f3efe9;
}

.edited-picture figcaption {
  color: var(--av-muted);
  font-size: 12px;
}

.audio-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--av-radius-sm);
  background: var(--av-panel-raised);
}

.audio-name {
  color: var(--av-text-soft);
  font-size: 13px;
}

.preview {
  width: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
}

.preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.swatches {
  display: flex;
  gap: 6px;
}

.swatch {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: 2px solid var(--av-border-strong);
  cursor: pointer;
}

.swatch.is-on {
  border-color: var(--av-accent);
}

.preview-head-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.preview-reset {
  border: 0;
  background: none;
  color: var(--av-cool);
  font-size: 12px;
  cursor: pointer;
}

.preview-stage {
  width: 100%;
  aspect-ratio: 1;
  max-height: 72vh;
  border-radius: var(--av-radius-sm);
  overflow: hidden;
  background: var(--av-bg-soft);
  touch-action: none;
}

.preview-stage.is-zoomed {
  cursor: grab;
}

.preview-stage.is-panning {
  cursor: grabbing;
}

.preview-zoom {
  width: 100%;
  height: 100%;
  transform-origin: 0 0;
  will-change: transform;
}

.preview-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 24px;
  color: var(--av-muted);
  font-size: 13px;
  text-align: center;
}

.slider {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--av-text-soft);
  font-size: 12px;
}

.slider input {
  flex: 1;
}

.preview-hint {
  color: var(--av-faint);
  font-size: 12px;
}

@media (max-width: 960px) {
  .create-layout {
    grid-template-columns: 1fr;
  }
}
</style>
