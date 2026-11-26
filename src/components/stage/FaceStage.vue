<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { createFaceRuntime, type FaceRuntime } from '../../services/face25d/runtime/FaceRuntime'
import type { FaceRig } from '../../services/face25d/types'

const props = withDefaults(
  defineProps<{
    rig: FaceRig
    rest: HTMLCanvasElement
    restClosed: HTMLCanvasElement
    background?: string
    /** Mouth openness 0..1 when nothing drives it from audio. */
    mouthOpen?: number
  }>(),
  { background: 'transparent', mouthOpen: 0 },
)

const canvas = ref<HTMLCanvasElement | null>(null)
const runtime = shallowRef<FaceRuntime | null>(null)
const error = ref('')
let pending = 0

onMounted(() => {
  if (!canvas.value) return
  try {
    runtime.value = createFaceRuntime(canvas.value, props.rig, { rest: props.rest, restClosed: props.restClosed })
    runtime.value.setMouthOpen(props.mouthOpen)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '角色显示失败'
  }
})

// Rebuilding the eye layers takes tens of milliseconds, so drags are batched.
watch(
  () => [props.rig, props.rest, props.restClosed] as const,
  ([rig, rest, restClosed]) => {
    window.clearTimeout(pending)
    pending = window.setTimeout(() => runtime.value?.update(rig, { rest, restClosed }), 80)
  },
)

watch(
  () => props.mouthOpen,
  (value) => runtime.value?.setMouthOpen(value),
)

onBeforeUnmount(() => {
  window.clearTimeout(pending)
  runtime.value?.destroy()
})

defineExpose({ runtime })
</script>

<template>
  <div class="face-stage" :style="{ background }">
    <canvas ref="canvas" class="face-canvas" />
    <p v-if="error" class="face-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.face-stage {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: inherit;
}

.face-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.face-error {
  position: absolute;
  inset: auto 12px 12px;
  color: var(--av-danger);
  font-size: 12px;
}
</style>
