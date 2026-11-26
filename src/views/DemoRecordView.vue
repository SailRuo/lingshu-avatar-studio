<script setup lang="ts">
/**
 * One-shot demo recorder for the 2.5D stage.
 * Loads public/demo-pack, runs a fixed choreography, and exposes
 * window.__demoDone for Playwright.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { CharacterManifest, MouthStateId } from '../types/character'
import type { RigDocument } from '../types/rig'
import { MouthDrive, sampleTrack, speechTracks } from '../services/audio/speechDrive'
import { REST_SHAPE } from '../services/audio/viseme'
import AvatarStage from '../components/stage/AvatarStage.vue'
import type { StageHandle } from '../services/render/StageRuntime'

const label = ref('加载中…')
const ready = ref(false)
const done = ref(false)
const manifest = ref<CharacterManifest | null>(null)
const rig = ref<RigDocument | null>(null)
const layers = ref<Record<string, Blob> | null>(null)
const stageRef = ref<InstanceType<typeof AvatarStage> | null>(null)

let stage: StageHandle | null = null
let cancelled = false

async function loadPack(): Promise<void> {
  const base = '/demo-pack'
  const [manifestJson, rigJson] = await Promise.all([
    fetch(`${base}/manifest.json`).then((r) => r.json()),
    fetch(`${base}/rig.json`).then((r) => r.json()),
  ])
  manifest.value = manifestJson
  rig.value = rigJson
  const layerIds = new Set(Object.keys(manifestJson.layers ?? {}))
  for (const def of Object.values(manifestJson.mouthStates?.states ?? {})) {
    if (def && typeof def === 'object' && 'layer' in def) {
      layerIds.add(String((def as { layer: string }).layer))
    }
  }
  const entries = await Promise.all(
    [...layerIds].map(async (id) => {
      const res = await fetch(`${base}/layers/${id}.png`)
      const blob = await res.blob()
      return [id, blob] as const
    }),
  )
  const closedRes = await fetch(`${base}/layers/headClosed.png`)
  if (closedRes.ok) entries.push(['headClosed', await closedRes.blob()])
  for (const [key, file] of [
    ['headSmile', 'head_smile.png'],
    ['headAngry', 'head_angry.png'],
    ['headSad', 'head_sad.png'],
    ['headSurprised', 'head_surprised.png'],
  ] as const) {
    const res = await fetch(`${base}/layers/${file}`)
    if (res.ok) entries.push([key, await res.blob()])
  }
  layers.value = Object.fromEntries(entries)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

async function speakLine(): Promise<void> {
  if (!stage) return
  const response = await fetch('/demo-pack/speech.mp3')
  if (!response.ok) throw new Error('缺少 speech.mp3')
  const bytes = await response.arrayBuffer()
  const audioCtx = new AudioContext()
  const decoded = await audioCtx.decodeAudioData(bytes.slice(0))
  const channel = decoded.getChannelData(0)
  const tracks = speechTracks(channel, decoded.sampleRate)
  const drive = new MouthDrive()
  const audio = new Audio('/demo-pack/speech.mp3')
  audio.preload = 'auto'
  const started = performance.now()
  try {
    await audio.play()
  } catch {
    // Headless playback can be blocked. The mouth still follows the decoded timeline.
  }
  ;(window as unknown as { __speechWall?: number }).__speechWall = Date.now()
  await new Promise<void>((resolve) => {
      let shown: MouthStateId = 'rest'
      let last = 0
      const tick = () => {
      if (cancelled) {
        audio.pause()
        resolve()
        return
      }
      const now = performance.now()
      const elapsed = audio.paused ? (now - started) / 1000 : audio.currentTime
      const want = drive.step(
        sampleTrack(tracks.open, elapsed),
        sampleTrack(tracks.vowel, elapsed),
        Math.max(0, elapsed - last),
        () => true,
      )
      last = elapsed
      if (want !== shown) {
        shown = want
        stage?.setMouthState(shown)
      }
      if (elapsed >= decoded.duration - 0.04) {
        resolve()
        return
      }
      window.requestAnimationFrame(tick)
    }
    tick()
  })
  void audioCtx.close()
}

async function runShow(): Promise<void> {
  if (!stage) return
  const set = (text: string) => {
    label.value = text
  }

  set('对口型')
  stage.setExpression('neutral')
  stage.setParams({ ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0 })
  await sleep(700)
  if (cancelled) return

  await speakLine()
  stage.stopSpeaking()
  stage.setMouthState('rest')
  stage.setMouthShape(REST_SHAPE)
  await sleep(600)

  done.value = true
  ;(window as unknown as { __demoDone?: boolean }).__demoDone = true
}

function onReady(handle: StageHandle): void {
  stage = handle
  ready.value = true
  void runShow()
}

onMounted(async () => {
  ;(window as unknown as { __demoDone?: boolean }).__demoDone = false
  try {
    await loadPack()
  } catch (err) {
    label.value = `加载失败：${err instanceof Error ? err.message : String(err)}`
  }
})

onBeforeUnmount(() => {
  cancelled = true
})
</script>

<template>
  <div class="demo">
    <div class="badge">{{ label }}</div>
    <div v-if="manifest && rig && layers" class="stage-wrap">
      <AvatarStage
        ref="stageRef"
        :manifest="manifest"
        :rig="rig"
        :layers="layers"
        @ready="onReady"
      />
    </div>
    <p class="meta">2.5D · 小栗 · 对口型</p>
  </div>
</template>

<style scoped>
.demo {
  position: relative;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background:
    radial-gradient(ellipse at 50% 20%, rgba(90, 140, 180, 0.18), transparent 55%),
    linear-gradient(165deg, #121820 0%, #0a0e15 55%, #151018 100%);
}

.stage-wrap {
  position: absolute;
  inset: 0;
}

.badge {
  position: absolute;
  top: 28px;
  left: 50%;
  z-index: 5;
  transform: translateX(-50%);
  padding: 10px 18px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 999px;
  background: rgba(8, 12, 19, 0.72);
  color: #f2f5f8;
  font: 600 15px/1.2 "PingFang SC", "Hiragino Sans GB", sans-serif;
  letter-spacing: 0.04em;
  backdrop-filter: blur(10px);
}

.meta {
  position: absolute;
  right: 24px;
  bottom: 22px;
  z-index: 5;
  margin: 0;
  color: rgba(242, 245, 248, 0.45);
  font: 12px/1.4 "SF Pro Text", "PingFang SC", sans-serif;
}
</style>
