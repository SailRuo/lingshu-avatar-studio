<script setup lang="ts">
import { computed, ref } from 'vue'
import { createBodyMesh, MESH_COLS } from '../../services/face25d/runtime/bodyMesh'
import { weightsFromMembership, type HairMembership } from '../../services/face25d/derive/hairWeights'
import type { FaceRig } from '../../services/face25d/types'

const props = defineProps<{
  imageUrl: string
  rig: FaceRig
  modelValue: HairMembership
}>()

const emit = defineEmits<{ 'update:modelValue': [value: HairMembership] }>()

const mode = ref<'add' | 'erase'>('add')
const radius = ref(2)
const svg = ref<SVGSVGElement | null>(null)
let painting = false

const mesh = computed(() => createBodyMesh(props.rig.width, props.rig.height))
const weights = computed(() => weightsFromMembership(props.rig, props.modelValue))
const cell = computed(() => props.rig.width / MESH_COLS)
const dots = computed(() => {
  const { rest } = mesh.value
  return Array.from(props.modelValue, (member, i) => ({
    x: rest[i * 2],
    y: rest[i * 2 + 1],
    member: member === 1,
    weight: weights.value[i] ?? 0,
  }))
})

function paint(event: PointerEvent): void {
  const ctm = svg.value?.getScreenCTM()
  if (!ctm) return
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse())
  const reach = radius.value * cell.value
  const { rest } = mesh.value
  const next = new Uint8Array(props.modelValue)
  const value = mode.value === 'add' ? 1 : 0
  let changed = false
  for (let i = 0; i < next.length; i++) {
    if (Math.hypot(rest[i * 2] - p.x, rest[i * 2 + 1] - p.y) > reach || next[i] === value) continue
    next[i] = value
    changed = true
  }
  if (changed) emit('update:modelValue', next)
}

function down(event: PointerEvent): void {
  painting = true
  svg.value?.setPointerCapture(event.pointerId)
  paint(event)
}

function move(event: PointerEvent): void {
  if (painting) paint(event)
}

function up(event: PointerEvent): void {
  painting = false
  svg.value?.releasePointerCapture(event.pointerId)
}
</script>

<template>
  <div class="brush">
    <div class="brush-tools">
      <div class="segmented" role="group" aria-label="笔刷">
        <button type="button" :class="{ 'is-on': mode === 'add' }" @click="mode = 'add'">刷头发</button>
        <button type="button" :class="{ 'is-on': mode === 'erase' }" @click="mode = 'erase'">擦掉</button>
      </div>
      <label class="size">
        笔刷
        <input v-model.number="radius" type="range" min="1" max="4" step="0.5" />
      </label>
      <span class="legend"><i class="dot is-member" /> 算作头发 <i class="dot is-weight" /> 摆动幅度</span>
    </div>
    <svg
      ref="svg"
      class="brush-canvas"
      :viewBox="`0 0 ${rig.width} ${rig.height}`"
      preserveAspectRatio="xMidYMid meet"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
    >
      <image :href="imageUrl" x="0" y="0" :width="rig.width" :height="rig.height" />
      <g v-for="(dot, i) in dots" :key="i">
        <circle
          :cx="dot.x"
          :cy="dot.y"
          :r="cell * 0.34"
          fill="none"
          :stroke="dot.member ? 'rgba(80, 220, 210, 0.95)' : 'rgba(0, 0, 0, 0.1)'"
          :stroke-width="cell * (dot.member ? 0.09 : 0.04)"
        />
        <circle v-if="dot.weight > 0.02" :cx="dot.x" :cy="dot.y" :r="cell * (0.06 + 0.22 * dot.weight)" fill="#ff8c3c" />
      </g>
    </svg>
  </div>
</template>

<style scoped>
.brush {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.brush-tools {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--av-text-soft);
}

.segmented {
  display: inline-flex;
  border: 1px solid var(--av-border-strong);
  border-radius: 999px;
  overflow: hidden;
}

.segmented button {
  padding: 5px 12px;
  border: 0;
  background: transparent;
  color: var(--av-muted);
  font-size: 12px;
  cursor: pointer;
}

.segmented button.is-on {
  background: var(--av-accent-soft);
  color: var(--av-accent-strong);
}

.size {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.legend {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--av-faint);
}

.dot {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 999px;
}

.dot.is-member {
  border: 2px solid rgba(80, 220, 210, 0.95);
}

.dot.is-weight {
  background: rgba(255, 140, 60, 0.9);
}

.brush-canvas {
  flex: 1;
  min-height: 0;
  width: 100%;
  height: 100%;
  border-radius: var(--av-radius-sm);
  background: #f3efe9;
  touch-action: none;
  cursor: crosshair;
}
</style>
