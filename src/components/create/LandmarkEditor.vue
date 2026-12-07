<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { shapesFromClicks, type EyeClicks } from '../../services/face25d/detect/clicks'
import { defaultBrows, type FaceShapes } from '../../services/face25d/rig'
import type { Ellipse, Point } from '../../services/face25d/types'

type ViewBox = { x: number; y: number; w: number; h: number }

const props = defineProps<{
  imageUrl: string
  width: number
  height: number
  /** Null starts the guided clicks. */
  modelValue: FaceShapes | null
  /** Applied once to the shapes the ten clicks make. */
  refine?: (shapes: FaceShapes) => FaceShapes
  /** The head-body line; shown and draggable when set. */
  neckY?: number
  /** The next click reads a colour instead of moving a point. */
  picking?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: FaceShapes]
  'update:neckY': [value: number]
  pick: [point: Point]
}>()

const CLICK_STEPS = [
  '画面左边那只眼：左眼角',
  '画面左边那只眼：右眼角',
  '画面左边那只眼：上眼睑最高处',
  '画面左边那只眼：下眼睑最低处',
  '画面右边那只眼：左眼角',
  '画面右边那只眼：右眼角',
  '画面右边那只眼：上眼睑最高处',
  '画面右边那只眼：下眼睑最低处',
  '左嘴角',
  '右嘴角',
]

const svg = ref<SVGSVGElement | null>(null)
const clicks = ref<Point[]>([])
const showAll = ref(false)
/** Wheel-zoom / pan override; null falls back to the auto face / full-frame crop. */
const userView = ref<ViewBox | null>(null)
/** Local copy while dragging a handle, so the dots follow the pointer without waiting on the parent. */
const draft = ref<FaceShapes | null>(null)
const draftNeck = ref<number | null>(null)

type Target =
  | { kind: 'opening'; eye: number; index: number }
  | { kind: 'iris'; eye: number; part: 'center' | 'rx' | 'ry' }
  | { kind: 'mouth'; side: 'left' | 'right' }
  | { kind: 'brow'; index: number }
  | { kind: 'neck' }
const dragging = ref<Target | null>(null)
const panning = ref(false)
const panLast = ref<{ x: number; y: number } | null>(null)
let emitFrame = 0

const clicking = computed(() => !props.modelValue)
const clickPrompt = computed(() => CLICK_STEPS[clicks.value.length] ?? '')
const displayShapes = computed(() => draft.value ?? props.modelValue)
const displayNeck = computed(() => draftNeck.value ?? props.neckY)
const brows = computed<[Ellipse, Ellipse] | null>(() =>
  displayShapes.value ? (displayShapes.value.brows ?? defaultBrows(displayShapes.value.eyes)) : null,
)

function clampView(box: ViewBox): ViewBox {
  const aspect = props.width / props.height
  let { w, h } = box
  if (w / h > aspect) h = w / aspect
  else w = h * aspect
  w = Math.min(Math.max(w, props.width * 0.08), props.width)
  h = w / aspect
  if (h > props.height) {
    h = props.height
    w = h * aspect
  }
  return {
    x: Math.min(Math.max(0, box.x), props.width - w),
    y: Math.min(Math.max(0, box.y), props.height - h),
    w,
    h,
  }
}

function autoView(): ViewBox {
  // Use the committed props, not the drag draft — otherwise the crop chases the point.
  const shapes = props.modelValue
  if (!shapes || showAll.value) return { x: 0, y: 0, w: props.width, h: props.height }
  const pts: Point[] = [shapes.mouth.left, shapes.mouth.right]
  for (const eye of shapes.eyes) {
    pts.push(...eye.opening, { x: eye.iris.cx - eye.iris.rx, y: eye.iris.cy - eye.iris.ry })
    pts.push({ x: eye.iris.cx + eye.iris.rx, y: eye.iris.cy + eye.iris.ry })
  }
  const shapeBrows = shapes.brows ?? defaultBrows(shapes.eyes)
  for (const b of shapeBrows) pts.push({ x: b.cx - b.rx, y: b.cy - b.ry })
  if (props.neckY !== undefined) pts.push({ x: shapes.mouth.left.x, y: props.neckY + 10 })
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  let w = Math.max(...xs) - Math.min(...xs)
  let h = Math.max(...ys) - Math.min(...ys)
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2
  w *= 1.45
  h *= 1.45
  return clampView({ x: cx - w / 2, y: cy - h / 2, w, h })
}

const viewBox = computed(() => userView.value ?? autoView())
const handle = computed(() => Math.max(2.2, viewBox.value.w / 160))
const stroke = computed(() => Math.max(0.6, viewBox.value.w / 600))
const hit = computed(() => Math.max(handle.value * 2.2, viewBox.value.w / 90))

watch(showAll, () => {
  userView.value = null
})

watch(
  () => [props.width, props.height, props.imageUrl] as const,
  () => {
    userView.value = null
  },
)

function toImage(event: { clientX: number; clientY: number }): Point {
  const el = svg.value
  const ctm = el?.getScreenCTM()
  if (!el || !ctm) return { x: 0, y: 0 }
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse())
  return { x: Math.min(props.width, Math.max(0, p.x)), y: Math.min(props.height, Math.max(0, p.y)) }
}

function screenToViewScale(): number {
  const el = svg.value
  if (!el) return 1
  const rect = el.getBoundingClientRect()
  const box = viewBox.value
  return Math.min(rect.width / box.w, rect.height / box.h) || 1
}

function cloneShapes(shapes: FaceShapes): FaceShapes {
  return {
    eyes: shapes.eyes.map((e) => ({
      opening: e.opening.map((q) => ({ ...q })),
      iris: { ...e.iris },
    })) as FaceShapes['eyes'],
    brows: (shapes.brows ?? defaultBrows(shapes.eyes)).map((b) => ({ ...b })) as [Ellipse, Ellipse],
    mouth: { left: { ...shapes.mouth.left }, right: { ...shapes.mouth.right } },
  }
}

function scheduleParentSync(): void {
  if (emitFrame) return
  emitFrame = requestAnimationFrame(() => {
    emitFrame = 0
    if (draft.value) emit('update:modelValue', draft.value)
    if (draftNeck.value !== null) emit('update:neckY', draftNeck.value)
  })
}

function flushParentSync(): void {
  if (emitFrame) {
    cancelAnimationFrame(emitFrame)
    emitFrame = 0
  }
  if (draft.value) {
    emit('update:modelValue', draft.value)
    draft.value = null
  }
  if (draftNeck.value !== null) {
    emit('update:neckY', draftNeck.value)
    draftNeck.value = null
  }
}

function onWheel(event: WheelEvent): void {
  if (clicking.value) return
  event.preventDefault()
  const box = viewBox.value
  const focus = toImage(event)
  const factor = event.deltaY > 0 ? 1.14 : 1 / 1.14
  const rx = (focus.x - box.x) / box.w
  const ry = (focus.y - box.y) / box.h
  userView.value = clampView({
    x: focus.x - rx * box.w * factor,
    y: focus.y - ry * box.h * factor,
    w: box.w * factor,
    h: box.h * factor,
  })
}

function resetZoom(): void {
  userView.value = null
  showAll.value = !showAll.value
}

function onCanvasDown(event: PointerEvent): void {
  if (props.picking) {
    emit('pick', toImage(event))
    return
  }
  if (clicking.value) {
    clicks.value = [...clicks.value, toImage(event)]
    if (clicks.value.length < CLICK_STEPS.length) return
    const c = clicks.value
    const eye = (i: number): EyeClicks => ({ outer: c[i], inner: c[i + 1], top: c[i + 2], bottom: c[i + 3] })
    const shapes = shapesFromClicks(eye(0), eye(4), [c[8], c[9]])
    emit('update:modelValue', props.refine ? props.refine(shapes) : shapes)
    clicks.value = []
    return
  }
  if (!userView.value) userView.value = { ...viewBox.value }
  panning.value = true
  panLast.value = { x: event.clientX, y: event.clientY }
  svg.value?.setPointerCapture(event.pointerId)
}

function undoClick(): void {
  clicks.value = clicks.value.slice(0, -1)
}

function startDrag(target: Target, event: PointerEvent): void {
  event.stopPropagation()
  event.preventDefault()
  const shapes = props.modelValue
  if (!shapes) return
  panning.value = false
  panLast.value = null
  dragging.value = target
  // Freeze the current crop so parent sync mid-drag does not re-center the view.
  if (!userView.value) userView.value = { ...viewBox.value }
  if (target.kind === 'neck') {
    draftNeck.value = props.neckY ?? Math.round(toImage(event).y)
  } else {
    draft.value = cloneShapes(shapes)
  }
  svg.value?.setPointerCapture(event.pointerId)
}

function onMove(event: PointerEvent): void {
  if (panning.value && panLast.value && userView.value) {
    const scale = screenToViewScale()
    const dx = (event.clientX - panLast.value.x) / scale
    const dy = (event.clientY - panLast.value.y) / scale
    const box = userView.value
    userView.value = clampView({
      x: box.x - dx,
      y: box.y - dy,
      w: box.w,
      h: box.h,
    })
    panLast.value = { x: event.clientX, y: event.clientY }
    return
  }

  const target = dragging.value
  if (!target) return
  const p = toImage(event)
  if (target.kind === 'neck') {
    draftNeck.value = Math.round(p.y)
    scheduleParentSync()
    return
  }
  const shapes = draft.value
  if (!shapes) return
  if (target.kind === 'opening') shapes.eyes[target.eye].opening[target.index] = p
  else if (target.kind === 'iris') {
    const iris = shapes.eyes[target.eye].iris
    if (target.part === 'center') {
      iris.cx = p.x
      iris.cy = p.y
    } else if (target.part === 'rx') iris.rx = Math.max(2, Math.abs(p.x - iris.cx))
    else iris.ry = Math.max(2, Math.abs(p.y - iris.cy))
  } else if (target.kind === 'mouth') shapes.mouth[target.side] = p
  else {
    shapes.brows![target.index].cx = p.x
    shapes.brows![target.index].cy = p.y
  }
  draft.value = {
    eyes: shapes.eyes,
    brows: shapes.brows,
    mouth: shapes.mouth,
  }
  scheduleParentSync()
}

function endDrag(event: PointerEvent): void {
  if (panning.value) {
    panning.value = false
    panLast.value = null
    svg.value?.releasePointerCapture(event.pointerId)
    return
  }
  if (!dragging.value) return
  dragging.value = null
  flushParentSync()
  svg.value?.releasePointerCapture(event.pointerId)
}

function polygon(points: Point[]): string {
  return points.map((p) => `${p.x},${p.y}`).join(' ')
}

defineExpose({ undoClick, clicks })
</script>

<template>
  <div class="landmark-editor">
    <div class="editor-bar">
      <p v-if="clicking" class="editor-prompt">
        <span class="prompt-step">{{ clicks.length + 1 }}/{{ CLICK_STEPS.length }}</span>
        请点：{{ clickPrompt }}
      </p>
      <p v-else class="editor-prompt">
        拖绿点调眼眶，空白处拖动画布，滚轮放大。虚线是头身分界。
      </p>
      <div class="editor-actions">
        <button v-if="clicking && clicks.length" type="button" class="editor-link" @click="undoClick">撤销一步</button>
        <button v-if="!clicking && userView" type="button" class="editor-link" @click="userView = null">复位缩放</button>
        <button v-if="!clicking" type="button" class="editor-link" @click="resetZoom">
          {{ showAll ? '放大到脸部' : '看全图' }}
        </button>
      </div>
    </div>
    <svg
      ref="svg"
      class="editor-svg"
      :class="{ 'is-clicking': clicking || picking, 'is-panning': panning, 'is-dragging': Boolean(dragging) }"
      :viewBox="`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`"
      preserveAspectRatio="xMidYMid meet"
      @wheel.prevent="onWheel"
      @pointerdown="onCanvasDown"
      @pointermove="onMove"
      @pointerup="endDrag"
      @pointercancel="endDrag"
    >
      <image :href="imageUrl" x="0" y="0" :width="width" :height="height" />
      <g v-if="clicking">
        <circle
          v-for="(p, i) in clicks"
          :key="i"
          :cx="p.x"
          :cy="p.y"
          :r="Math.max(3, width / 220)"
          class="click-dot"
          :class="{ 'is-mouth': i >= 8 }"
        />
      </g>
      <g v-else-if="displayShapes" :stroke-width="stroke">
        <template v-for="(eye, e) in displayShapes.eyes" :key="`eye-${e}`">
          <polygon :points="polygon(eye.opening)" class="shape-opening" />
          <ellipse :cx="eye.iris.cx" :cy="eye.iris.cy" :rx="eye.iris.rx" :ry="eye.iris.ry" class="shape-iris" />
          <template v-for="(p, i) in eye.opening" :key="`o-${e}-${i}`">
            <circle :cx="p.x" :cy="p.y" :r="hit" class="hit" @pointerdown="startDrag({ kind: 'opening', eye: e, index: i }, $event)" />
            <circle :cx="p.x" :cy="p.y" :r="handle * 0.8" class="handle handle-opening" />
          </template>
          <circle :cx="eye.iris.cx" :cy="eye.iris.cy" :r="hit" class="hit" @pointerdown="startDrag({ kind: 'iris', eye: e, part: 'center' }, $event)" />
          <circle :cx="eye.iris.cx" :cy="eye.iris.cy" :r="handle" class="handle handle-iris" />
          <rect
            :x="eye.iris.cx + eye.iris.rx - hit"
            :y="eye.iris.cy - hit"
            :width="hit * 2"
            :height="hit * 2"
            class="hit"
            @pointerdown="startDrag({ kind: 'iris', eye: e, part: 'rx' }, $event)"
          />
          <rect
            :x="eye.iris.cx + eye.iris.rx - handle"
            :y="eye.iris.cy - handle"
            :width="handle * 2"
            :height="handle * 2"
            class="handle handle-iris"
          />
          <rect
            :x="eye.iris.cx - hit"
            :y="eye.iris.cy + eye.iris.ry - hit"
            :width="hit * 2"
            :height="hit * 2"
            class="hit"
            @pointerdown="startDrag({ kind: 'iris', eye: e, part: 'ry' }, $event)"
          />
          <rect
            :x="eye.iris.cx - handle"
            :y="eye.iris.cy + eye.iris.ry - handle"
            :width="handle * 2"
            :height="handle * 2"
            class="handle handle-iris"
          />
        </template>
        <template v-for="(b, i) in brows ?? []" :key="`brow-${i}`">
          <ellipse :cx="b.cx" :cy="b.cy" :rx="b.rx" :ry="b.ry" class="shape-brow" />
          <circle :cx="b.cx" :cy="b.cy" :r="hit" class="hit" @pointerdown="startDrag({ kind: 'brow', index: i }, $event)" />
          <circle :cx="b.cx" :cy="b.cy" :r="handle" class="handle handle-brow" />
        </template>
        <line
          :x1="displayShapes.mouth.left.x"
          :y1="displayShapes.mouth.left.y"
          :x2="displayShapes.mouth.right.x"
          :y2="displayShapes.mouth.right.y"
          class="shape-mouth"
        />
        <template v-for="side in ['left', 'right'] as const" :key="side">
          <circle
            :cx="displayShapes.mouth[side].x"
            :cy="displayShapes.mouth[side].y"
            :r="hit"
            class="hit"
            @pointerdown="startDrag({ kind: 'mouth', side }, $event)"
          />
          <circle
            :cx="displayShapes.mouth[side].x"
            :cy="displayShapes.mouth[side].y"
            :r="handle"
            class="handle handle-mouth"
          />
        </template>
        <g v-if="displayNeck !== undefined" class="neck" @pointerdown="startDrag({ kind: 'neck' }, $event)">
          <line :x1="viewBox.x" :x2="viewBox.x + viewBox.w" :y1="displayNeck" :y2="displayNeck" class="shape-neck" />
          <line
            :x1="viewBox.x"
            :x2="viewBox.x + viewBox.w"
            :y1="displayNeck"
            :y2="displayNeck"
            :stroke-width="handle * 2.5"
            class="neck-grab"
          />
          <text :x="viewBox.x + handle * 2" :y="displayNeck - handle * 1.2" :font-size="handle * 3.2" class="neck-label">
            头身分界（拖动）
          </text>
        </g>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.shape-neck {
  stroke: #f5c451;
  stroke-dasharray: 6 4;
  vector-effect: non-scaling-stroke;
  stroke-width: 1.5;
}

.neck-grab {
  stroke: transparent;
  cursor: ns-resize;
}

.neck-label {
  fill: #f5c451;
  pointer-events: none;
}

.landmark-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.editor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.editor-prompt {
  color: var(--av-text-soft);
  font-size: 13px;
  line-height: 1.5;
}

.prompt-step {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--av-accent-soft);
  color: var(--av-accent-strong);
  font-size: 12px;
}

.editor-actions {
  display: flex;
  gap: 12px;
  flex-shrink: 0;
}

.editor-link {
  border: 0;
  background: none;
  color: var(--av-cool);
  font-size: 12px;
  cursor: pointer;
}

.editor-svg {
  flex: 1;
  min-height: 0;
  width: 100%;
  height: 100%;
  border-radius: var(--av-radius-sm);
  background: #f4f4f4;
  touch-action: none;
  user-select: none;
  cursor: grab;
}

.editor-svg.is-clicking {
  cursor: crosshair;
}

.editor-svg.is-panning,
.editor-svg.is-dragging {
  cursor: grabbing;
}

.hit {
  fill: transparent;
  stroke: none;
  cursor: grab;
  pointer-events: all;
}

.click-dot {
  fill: #22c55e;
  stroke: #fff;
  stroke-width: 1.5;
}

.click-dot.is-mouth {
  fill: #f97316;
}

.shape-opening {
  fill: rgba(34, 197, 94, 0.12);
  stroke: #22c55e;
}

.shape-iris {
  fill: none;
  stroke: #a855f7;
}

.shape-brow {
  fill: none;
  stroke: #3b82f6;
  stroke-dasharray: 3 2;
}

.shape-mouth {
  stroke: #f97316;
  stroke-dasharray: 3 2;
}

.handle {
  stroke: #fff;
  stroke-width: 0.6;
  pointer-events: none;
}

.handle-opening {
  fill: #22c55e;
}

.handle-iris {
  fill: #a855f7;
}

.handle-brow {
  fill: #3b82f6;
}

.handle-mouth {
  fill: #f97316;
}
</style>
