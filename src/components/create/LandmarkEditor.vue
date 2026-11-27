<script setup lang="ts">
import { computed, ref } from 'vue'
import { shapesFromClicks, type EyeClicks } from '../../services/face25d/detect/clicks'
import { defaultBrows, type FaceShapes } from '../../services/face25d/rig'
import type { Ellipse, Point } from '../../services/face25d/types'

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
}>()

const emit = defineEmits<{ 'update:modelValue': [value: FaceShapes]; 'update:neckY': [value: number] }>()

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

type Target =
  | { kind: 'opening'; eye: number; index: number }
  | { kind: 'iris'; eye: number; part: 'center' | 'rx' | 'ry' }
  | { kind: 'mouth'; side: 'left' | 'right' }
  | { kind: 'brow'; index: number }
  | { kind: 'neck' }
const dragging = ref<Target | null>(null)

const clicking = computed(() => !props.modelValue)
const clickPrompt = computed(() => CLICK_STEPS[clicks.value.length] ?? '')
const brows = computed<[Ellipse, Ellipse] | null>(() =>
  props.modelValue ? (props.modelValue.brows ?? defaultBrows(props.modelValue.eyes)) : null,
)

const viewBox = computed(() => {
  const shapes = props.modelValue
  if (!shapes || showAll.value) return { x: 0, y: 0, w: props.width, h: props.height }
  const pts: Point[] = [shapes.mouth.left, shapes.mouth.right]
  for (const eye of shapes.eyes) {
    pts.push(...eye.opening, { x: eye.iris.cx - eye.iris.rx, y: eye.iris.cy - eye.iris.ry })
    pts.push({ x: eye.iris.cx + eye.iris.rx, y: eye.iris.cy + eye.iris.ry })
  }
  for (const b of brows.value ?? []) pts.push({ x: b.cx - b.rx, y: b.cy - b.ry })
  if (props.neckY !== undefined) pts.push({ x: shapes.mouth.left.x, y: props.neckY + 10 })
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  let w = Math.max(...xs) - Math.min(...xs)
  let h = Math.max(...ys) - Math.min(...ys)
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2
  w *= 1.45
  h *= 1.45
  // Keep the box at the picture's aspect, so nothing is letterboxed oddly.
  const aspect = props.width / props.height
  if (w / h > aspect) h = w / aspect
  else w = h * aspect
  w = Math.min(w, props.width)
  h = Math.min(h, props.height)
  return {
    x: Math.min(Math.max(0, cx - w / 2), props.width - w),
    y: Math.min(Math.max(0, cy - h / 2), props.height - h),
    w,
    h,
  }
})
const handle = computed(() => Math.max(2.2, viewBox.value.w / 160))
const stroke = computed(() => Math.max(0.6, viewBox.value.w / 600))

function toImage(event: PointerEvent): Point {
  const el = svg.value
  const ctm = el?.getScreenCTM()
  if (!el || !ctm) return { x: 0, y: 0 }
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse())
  return { x: Math.min(props.width, Math.max(0, p.x)), y: Math.min(props.height, Math.max(0, p.y)) }
}

function onCanvasDown(event: PointerEvent): void {
  if (!clicking.value) return
  clicks.value = [...clicks.value, toImage(event)]
  if (clicks.value.length < CLICK_STEPS.length) return
  const c = clicks.value
  const eye = (i: number): EyeClicks => ({ outer: c[i], inner: c[i + 1], top: c[i + 2], bottom: c[i + 3] })
  const shapes = shapesFromClicks(eye(0), eye(4), [c[8], c[9]])
  emit('update:modelValue', props.refine ? props.refine(shapes) : shapes)
  clicks.value = []
}

function undoClick(): void {
  clicks.value = clicks.value.slice(0, -1)
}

function startDrag(target: Target, event: PointerEvent): void {
  event.stopPropagation()
  dragging.value = target
  svg.value?.setPointerCapture(event.pointerId)
}

function onMove(event: PointerEvent): void {
  const target = dragging.value
  const shapes = props.modelValue
  if (!target || !shapes) return
  const p = toImage(event)
  if (target.kind === 'neck') {
    emit('update:neckY', Math.round(p.y))
    return
  }
  const next: FaceShapes = {
    eyes: shapes.eyes.map((e) => ({ opening: e.opening.map((q) => ({ ...q })), iris: { ...e.iris } })) as FaceShapes['eyes'],
    brows: (shapes.brows ?? defaultBrows(shapes.eyes)).map((b) => ({ ...b })) as [Ellipse, Ellipse],
    mouth: { left: { ...shapes.mouth.left }, right: { ...shapes.mouth.right } },
  }
  if (target.kind === 'opening') next.eyes[target.eye].opening[target.index] = p
  else if (target.kind === 'iris') {
    const iris = next.eyes[target.eye].iris
    if (target.part === 'center') {
      iris.cx = p.x
      iris.cy = p.y
    } else if (target.part === 'rx') iris.rx = Math.max(2, Math.abs(p.x - iris.cx))
    else iris.ry = Math.max(2, Math.abs(p.y - iris.cy))
  } else if (target.kind === 'mouth') next.mouth[target.side] = p
  else {
    next.brows![target.index].cx = p.x
    next.brows![target.index].cy = p.y
  }
  emit('update:modelValue', next)
}

function endDrag(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = null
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
        拖动绿色点贴住眼眶内沿，紫色椭圆套住瞳孔，橙色点放在嘴角，蓝色椭圆放在眉毛上；虚线是头身分界，放在下巴下方。
      </p>
      <div class="editor-actions">
        <button v-if="clicking && clicks.length" type="button" class="editor-link" @click="undoClick">撤销一步</button>
        <button v-if="!clicking" type="button" class="editor-link" @click="showAll = !showAll">
          {{ showAll ? '放大到脸部' : '看全图' }}
        </button>
      </div>
    </div>
    <svg
      ref="svg"
      class="editor-svg"
      :class="{ 'is-clicking': clicking }"
      :viewBox="`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`"
      preserveAspectRatio="xMidYMid meet"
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
      <g v-else-if="modelValue" :stroke-width="stroke">
        <template v-for="(eye, e) in modelValue.eyes" :key="`eye-${e}`">
          <polygon :points="polygon(eye.opening)" class="shape-opening" />
          <ellipse :cx="eye.iris.cx" :cy="eye.iris.cy" :rx="eye.iris.rx" :ry="eye.iris.ry" class="shape-iris" />
          <circle
            v-for="(p, i) in eye.opening"
            :key="`o-${e}-${i}`"
            :cx="p.x"
            :cy="p.y"
            :r="handle * 0.8"
            class="handle handle-opening"
            @pointerdown="startDrag({ kind: 'opening', eye: e, index: i }, $event)"
          />
          <circle
            :cx="eye.iris.cx"
            :cy="eye.iris.cy"
            :r="handle"
            class="handle handle-iris"
            @pointerdown="startDrag({ kind: 'iris', eye: e, part: 'center' }, $event)"
          />
          <rect
            :x="eye.iris.cx + eye.iris.rx - handle"
            :y="eye.iris.cy - handle"
            :width="handle * 2"
            :height="handle * 2"
            class="handle handle-iris"
            @pointerdown="startDrag({ kind: 'iris', eye: e, part: 'rx' }, $event)"
          />
          <rect
            :x="eye.iris.cx - handle"
            :y="eye.iris.cy + eye.iris.ry - handle"
            :width="handle * 2"
            :height="handle * 2"
            class="handle handle-iris"
            @pointerdown="startDrag({ kind: 'iris', eye: e, part: 'ry' }, $event)"
          />
        </template>
        <template v-for="(b, i) in brows ?? []" :key="`brow-${i}`">
          <ellipse :cx="b.cx" :cy="b.cy" :rx="b.rx" :ry="b.ry" class="shape-brow" />
          <circle
            :cx="b.cx"
            :cy="b.cy"
            :r="handle"
            class="handle handle-brow"
            @pointerdown="startDrag({ kind: 'brow', index: i }, $event)"
          />
        </template>
        <line
          :x1="modelValue.mouth.left.x"
          :y1="modelValue.mouth.left.y"
          :x2="modelValue.mouth.right.x"
          :y2="modelValue.mouth.right.y"
          class="shape-mouth"
        />
        <circle
          v-for="side in ['left', 'right'] as const"
          :key="side"
          :cx="modelValue.mouth[side].x"
          :cy="modelValue.mouth[side].y"
          :r="handle"
          class="handle handle-mouth"
          @pointerdown="startDrag({ kind: 'mouth', side }, $event)"
        />
        <g v-if="neckY !== undefined" class="neck" @pointerdown="startDrag({ kind: 'neck' }, $event)">
          <line :x1="viewBox.x" :x2="viewBox.x + viewBox.w" :y1="neckY" :y2="neckY" class="shape-neck" />
          <line
            :x1="viewBox.x"
            :x2="viewBox.x + viewBox.w"
            :y1="neckY"
            :y2="neckY"
            :stroke-width="handle * 2.5"
            class="neck-grab"
          />
          <text :x="viewBox.x + handle * 2" :y="neckY - handle * 1.2" :font-size="handle * 3.2" class="neck-label">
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
  min-width: 0;
}

.editor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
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
  width: 100%;
  aspect-ratio: v-bind('`${width} / ${height}`');
  max-height: 68vh;
  border-radius: var(--av-radius-sm);
  background: #f4f4f4;
  touch-action: none;
  user-select: none;
}

.editor-svg.is-clicking {
  cursor: crosshair;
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
  cursor: grab;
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
