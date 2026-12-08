<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { ArrowLeft, AudioLines, FileArchive, LoaderCircle, Music, Pencil, Sparkles, Zap } from 'lucide-vue-next'
import { isFaceRecord, type CharacterRecord, type FaceCharacterRecord } from '../types/character'
import { composeLegacyCanvas } from '../services/storage/legacy'
import { useCharacterStore } from '../stores/useCharacterStore'
import { useProviderStore } from '../stores/useProviderStore'
import { useUiStore } from '../stores/useUiStore'
import { stripForSpeech } from '../services/chat/persona'
import type { ExpressionId } from '../services/face25d/runtime/expressions'
import { EXPRESSION_KINDS, EXPRESSION_LABELS, type ExpressionKind } from '../services/face25d/expressionGeometry'
import { generateExpression } from '../services/face25d/expressionsArt'
import { generateMouthStates } from '../services/face25d/mouthStatesArt'
import { MOUTH_FRAMES, mouthFrameById, type MouthFrameId } from '../services/face25d/mouthFrames'
import { canvasToPng, faceThumbnail, withExpressionLayers, withMouthLayers } from '../services/face25d/pack'
import { pickReferenceId, synthesizeSpeech } from '../services/providers/tts'
import { fishLiveSupported, speakFishLive } from '../services/providers/fishLive'
import { userMessageForError } from '../services/providers/http'
import { SpeechQueue } from '../services/audio/ttsQueue'
import { exportCharacterZip, downloadBlob } from '../services/pack/exportZip'
import { loadWorkImage } from '../services/face25d/prepare'
import FaceStage from '../components/stage/FaceStage.vue'
import CharacterChatPanel from '../components/chat/CharacterChatPanel.vue'
import BaseButton from '../components/ui/BaseButton.vue'

const BACKGROUNDS = [
  { id: 'night', label: '深色', css: 'radial-gradient(ellipse at 50% 78%, rgba(224, 164, 92, 0.1), transparent 46%), linear-gradient(180deg, #0d1420, #080c13)' },
  { id: 'paper', label: '浅色', css: '#f3efe9' },
  { id: 'sky', label: '渐变', css: 'linear-gradient(180deg, #dfe9f5 0%, #f6efe6 100%)' },
]

const route = useRoute()
const characters = useCharacterStore()
const providers = useProviderStore()
const ui = useUiStore()

const record = shallowRef<FaceCharacterRecord | null>(null)
/** An older layered character: shown as a still picture with a rebuild offer. */
const legacy = shallowRef<CharacterRecord | null>(null)
const legacyUrl = ref('')
const rest = shallowRef<HTMLCanvasElement | null>(null)
const restClosed = shallowRef<HTMLCanvasElement | null>(null)
/** Model-made expression pictures; absent means the runtime draws them. */
const art = shallowRef<Partial<Record<ExpressionKind, HTMLCanvasElement>>>({})
/** Model-made speaking mouths, smallest opening first. */
const mouthArt = shallowRef<Array<{ open: number; canvas: HTMLCanvasElement }>>([])
/** Whether speech uses the model's mouths or the drawn mouth. */
const mouthMode = ref<'model' | 'procedural'>('procedural')
const generating = ref<'' | ExpressionKind | 'mouth'>('')
const artNote = ref('')
const loading = ref(true)
const notFound = ref(false)
const stage = ref<InstanceType<typeof FaceStage> | null>(null)
const ttsEnabled = ref(true)
const speaking = ref(false)
const exporting = ref(false)
const background = ref(BACKGROUNDS[0].css)
const speech = new SpeechQueue()

const rig = computed(() => record.value?.manifest.face ?? null)
const ttsProvider = computed(() => {
  const preferred = record.value?.persona.voice.providerId
  return (preferred ? providers.providerById(preferred) : undefined) || providers.roleProvider('tts')
})
const ttsReady = computed(
  () => !!ttsProvider.value && providers.hasKey(ttsProvider.value.id) && !!ttsProvider.value.baseUrl,
)
const ttsIssue = computed(() => {
  if (ttsReady.value) return ''
  if (!ttsProvider.value) return '还没有选择语音服务商，角色不会朗读。'
  if (!providers.hasKey(ttsProvider.value.id)) return '语音服务商还没有保存 Key，角色不会朗读。'
  if (!ttsProvider.value.baseUrl) return '语音服务商地址为空，角色不会朗读。'
  return '语音服务商还没准备好，角色不会朗读。'
})

/** The image provider that can repaint a crop, for model-made expressions. */
const artProvider = computed(() => {
  const provider = providers.roleProvider('image')
  return provider && providers.isRoleReady('image') && provider.supportsEdit ? provider : undefined
})

const generatedExpressions = computed(() => {
  const sources = record.value?.manifest.provenance.expressions
  return EXPRESSION_KINDS.filter((kind) => sources?.[kind] === 'generated').length
})

const MOUTH_MODE_KEY = 'avatar-mouth-mode:'

/** Per character, so one character can keep the drawn mouth while another uses the model's. */
function storedMouthMode(id: string): 'model' | 'procedural' {
  if (typeof localStorage === 'undefined') return 'procedural'
  return localStorage.getItem(`${MOUTH_MODE_KEY}${id}`) === 'model' ? 'model' : 'procedural'
}

function setMouthMode(mode: 'model' | 'procedural'): void {
  mouthMode.value = mode
  const id = record.value?.id
  if (!id || typeof localStorage === 'undefined') return
  localStorage.setItem(`${MOUTH_MODE_KEY}${id}`, mode)
}

/** The mouths handed to the stage; null keeps the drawn mouth. */
const stagedMouths = computed(() =>
  mouthMode.value === 'model' && mouthArt.value.length
    ? mouthArt.value.map((frame) => ({ open: frame.open, image: frame.canvas }))
    : null,
)

async function loadCharacter() {
  loading.value = true
  try {
    const found = await characters.get(String(route.params.id || ''))
    if (found && !isFaceRecord(found)) {
      legacy.value = found
      legacyUrl.value = (await composeLegacyCanvas(found)).toDataURL('image/png')
      return
    }
    if (!found || !isFaceRecord(found) || !found.layers.rest || !found.layers.restClosed) {
      notFound.value = true
      return
    }
    const side = Math.max(found.manifest.face.width, found.manifest.face.height)
    const load = (blob?: Blob) => (blob ? loadWorkImage(blob, side) : Promise.resolve(null))
    const [open, shut, ...pictures] = await Promise.all([
      load(found.layers.rest),
      load(found.layers.restClosed),
      ...EXPRESSION_KINDS.map((kind) => load(found.layers[kind])),
      ...MOUTH_FRAMES.map((frame) => load(found.layers[frame.id])),
    ])
    rest.value = open
    restClosed.value = shut
    const expressions: Partial<Record<ExpressionKind, HTMLCanvasElement>> = {}
    EXPRESSION_KINDS.forEach((kind, index) => {
      const canvas = pictures[index]
      if (canvas) expressions[kind] = canvas
    })
    art.value = expressions
    const mouths = pictures.slice(EXPRESSION_KINDS.length)
    mouthArt.value = mouths.flatMap((canvas, index) =>
      canvas ? [{ open: MOUTH_FRAMES[index].open, canvas }] : [],
    )
    mouthMode.value = mouthArt.value.length ? storedMouthMode(found.id) : 'procedural'
    record.value = found
    await providers.refreshKeyPresence()
    // Some older saves left a thumbnail with no bytes; rebuild it from the picture.
    if (!found.thumbnail || found.thumbnail.size === 0) void repairThumbnail(open)

  } finally {
    loading.value = false
  }
}

/**
 * A save can end up with a thumbnail that has no bytes, which the library then
 * shows as a broken card. Rebuild it from the picture and store it once.
 */
async function repairThumbnail(image: HTMLCanvasElement | null): Promise<void> {
  const character = record.value
  if (!image || !character || (character.thumbnail && character.thumbnail.size)) return
  try {
    const thumbnail = await canvasToPng(faceThumbnail(image, character.manifest.face))
    const now = Date.now()
    const updated: FaceCharacterRecord = {
      ...character,
      thumbnail,
      updatedAt: now,
      manifest: {
        ...character.manifest,
        updatedAt: now,
        files: { ...character.manifest.files, thumbnail: 'thumbnail.png' },
      },
    }
    await characters.save(updated)
    if (record.value?.id === character.id) record.value = updated
  } catch {
    // Keep the placeholder; the picture itself is fine.
  }
}

const EXPRESSIONS: Array<{ id: ExpressionId; label: string }> = [
  { id: 'neutral', label: '平静' },
  ...EXPRESSION_KINDS.map((kind) => ({ id: kind as ExpressionId, label: EXPRESSION_LABELS[kind] })),
]
const expression = ref<ExpressionId>('neutral')

/** Smile and blush are drawn when the model made none; the rest needs a picture. */
function expressionReady(id: ExpressionId): boolean {
  if (id === 'neutral') return true
  return id === 'smile' || id === 'shy' || Boolean(art.value[id])
}

function setExpression(id: ExpressionId) {
  expression.value = id
  stage.value?.runtime?.setExpression(id)
}

const eyesHeld = ref(false)
function blinkOnce() {
  eyesHeld.value = false
  stage.value?.runtime?.setBlinkHold(null)
  stage.value?.runtime?.blink()
}
function toggleEyesHeld() {
  eyesHeld.value = !eyesHeld.value
  stage.value?.runtime?.setBlinkHold(eyesHeld.value ? 1 : null)
}

// The runtime asks for the mouth every frame; between utterances the queue reports 0.
watch(
  () => stage.value?.runtime,
  (runtime) => {
    runtime?.setMouthSource(
      () => speech.openness(),
      () => speech.mouthShape(),
    )
    runtime?.setExpression(expression.value)
    runtime?.setBlinkHold(eyesHeld.value ? 1 : null)
  },
)

function stopSpeech() {
  speech.stop()
  speaking.value = false
}

async function run(task: () => Promise<void>) {
  stopSpeech()
  speaking.value = true
  stage.value?.runtime?.resetTalk()
  try {
    await task()
  } catch (err) {
    ui.notify(userMessageForError(err), 'error', 6000)
  } finally {
    speaking.value = false
  }
}

async function speakText(text: string) {
  const character = record.value
  const provider = ttsProvider.value
  if (!character || !ttsEnabled.value || !ttsReady.value || !provider) return
  const cleaned = stripForSpeech(text)
  if (!cleaned) return
  const key = await providers.getKey(provider.id)
  if (!key) {
    ui.notify('语音服务商还没有可用的 Key。', 'error')
    return
  }
  const voice = character.persona.voice.voiceId || providers.roleVoiceValue()
  const model = character.persona.voice.model || providers.roleModel('tts')
  const onError = (err: unknown) => ui.notify(userMessageForError(err), 'error', 6000)
  await run(() =>
    provider.kind === 'fishaudio' && fishLiveSupported()
      ? speech.speak(cleaned, {
          live: {
            run: (body, handlers) =>
              speakFishLive({
                provider,
                apiKey: key,
                text: body,
                model,
                referenceId: pickReferenceId(provider, voice),
                signal: handlers.signal,
                onAudio: handlers.onAudio,
              }),
          },
          onError,
        })
      : speech.speak(cleaned, {
          synthesize: (sentence, signal) =>
            synthesizeSpeech({ provider, apiKey: key, text: sentence, voice, modelOverride: model, signal }),
          onError,
        }),
  )
}

/** Plays the bundled sample so the mouth can be checked without a voice provider. */
function trySample() {
  void run(() =>
    speech.speak('试音', {
      synthesize: (_, signal) => fetch('/samples/speech.mp3', { signal }).then((r) => r.blob()),
    }),
  )
}

/** Makes the three speaking mouths with the image model; speech can switch to them. */
async function makeMouthArt(): Promise<void> {
  const canvas = rest.value
  const currentRig = rig.value
  const provider = artProvider.value
  if (!canvas || !currentRig || !provider || generating.value) return
  const apiKey = (await providers.getKey(provider.id)) ?? ''
  if (!apiKey) {
    ui.notify('图像服务商还没有可用的 Key。', 'error')
    return
  }
  const model = providers.roleModel('image') || undefined
  generating.value = 'mouth'
  try {
    const result = await generateMouthStates({
      rest: canvas,
      rig: currentRig,
      provider,
      apiKey,
      model,
      onProgress: (index, total, frame) => {
        artNote.value = `正在生成口型 ${index}/${total}（${frame.label}，每张通常 10～60 秒）…`
      },
      onAttempt: (frame, attempt, why) => {
        if (attempt > 1) artNote.value = `${frame.label}第一次没通过（${why}），换个说法再试…`
      },
    })
    const character = record.value
    if (!character) return
    if (!result.frames.length) {
      const why = result.failures.map((failure) => `${mouthFrameById(failure.id)?.label ?? failure.id}：${failure.message}`).join('；')
      artNote.value = `口型生成没成功（${why}），仍用程序画的嘴。`
      ui.notify('口型生成没成功，仍用程序口型', 'error', 6000)
      return
    }
    const blobs: Partial<Record<MouthFrameId, Blob>> = {}
    for (const frame of result.frames) blobs[frame.id] = await canvasToPng(frame.canvas)
    const updated = withMouthLayers(character, blobs)
    await characters.save(updated)
    record.value = updated
    mouthArt.value = result.frames
      .slice()
      .sort((a, b) => a.open - b.open)
      .map((frame) => ({ open: frame.open, canvas: frame.canvas }))
    const failed = result.failures.map((failure) => mouthFrameById(failure.id)?.label ?? failure.id)
    const done = failed.length
      ? `口型已生成 ${result.frames.length} 张；${failed.join('、')}没通过检查已跳过，相邻口型之间仍会过渡。`
      : `口型已生成 ${result.frames.length} 张。`
    artNote.value = `${done}仍用程序画的嘴，点「口型：程序」可切到模型口型对比。`
    ui.notify('口型已生成', 'success')
  } catch (err) {
    artNote.value = `口型生成没成功（${userMessageForError(err)}），仍用程序画的嘴。`
    ui.notify(userMessageForError(err), 'error', 6000)
  } finally {
    generating.value = ''
  }
}

/** Repaints the mouth, brows and cheeks with the image model, keeping everything else procedural. */
async function makeExpressionArt(): Promise<void> {
  const canvas = rest.value
  const currentRig = rig.value
  const provider = artProvider.value
  if (!canvas || !currentRig || !provider || generating.value) return
  const apiKey = (await providers.getKey(provider.id)) ?? ''
  if (!apiKey) {
    ui.notify('图像服务商还没有可用的 Key。', 'error')
    return
  }
  const model = providers.roleModel('image') || undefined
  try {
    for (const kind of EXPRESSION_KINDS) {
      generating.value = kind
      artNote.value = `正在生成${EXPRESSION_LABELS[kind]}（通常 10～60 秒）…`
      const result = await generateExpression({
        rest: canvas,
        rig: currentRig,
        kind,
        provider,
        apiKey,
        model,
        onAttempt: (attempt, why) => {
          if (attempt > 1) artNote.value = `第一次没通过（${why}），换个说法再试…`
        },
      })
      const character = record.value
      if (!character) return
      const made: Partial<Record<ExpressionKind, Blob>> = {}
      made[kind] = await canvasToPng(result.canvas)
      const updated = withExpressionLayers(character, made)
      await characters.save(updated)
      record.value = updated
      art.value = { ...art.value, [kind]: result.canvas }
    }
    artNote.value = '表情图已生成：只替换了嘴、眉毛和脸颊，眨眼、视线和口型仍由程序驱动。'
    ui.notify('表情图已生成', 'success')
  } catch (err) {
    artNote.value = `生成没成功（${userMessageForError(err)}），没生成的表情仍用程序画的，可以重试。`
    ui.notify(userMessageForError(err), 'error', 6000)
  } finally {
    generating.value = ''
  }
}

async function exportZip() {
  if (!record.value || exporting.value) return
  exporting.value = true
  try {
    const blob = await exportCharacterZip(record.value)
    const saved = await downloadBlob(blob, `${record.value.name}.avatar.zip`)
    if (saved) ui.notify('角色包已导出', 'success')
  } catch (err) {
    ui.notify(userMessageForError(err), 'error')
  } finally {
    exporting.value = false
  }
}

watch(ttsReady, (ready) => {
  if (!ready) ttsEnabled.value = false
})

onMounted(loadCharacter)
onBeforeUnmount(stopSpeech)
</script>

<template>
  <div v-if="loading" class="character-loading">
    <LoaderCircle :size="22" class="spin" />
    正在读取角色…
  </div>

  <div v-else-if="legacy" class="character-missing">
    <p class="av-kicker">Older character</p>
    <h1 class="av-title">{{ legacy.name }} 是旧版角色</h1>
    <p class="av-muted">旧版的分层动画已经下线。用这张图重新做一遍，五官确认后就能继续说话，人设会保留。</p>
    <img v-if="legacyUrl" :src="legacyUrl" :alt="legacy.name" class="legacy-picture" />
    <div class="legacy-actions">
      <RouterLink to="/"><BaseButton>返回工作室</BaseButton></RouterLink>
      <RouterLink :to="{ name: 'create', query: { from: legacy.id } }">
        <BaseButton variant="primary">用这张图重新做</BaseButton>
      </RouterLink>
    </div>
  </div>

  <div v-else-if="notFound || !record || !rig || !rest || !restClosed" class="character-missing">
    <p class="av-kicker">Not found</p>
    <h1 class="av-title">这个角色不在这里</h1>
    <p class="av-muted">可能已被删除，或角色包来自另一台设备。</p>
    <RouterLink to="/"><BaseButton variant="primary">返回工作室</BaseButton></RouterLink>
  </div>

  <div v-else class="character-page">
    <header class="character-head">
      <div class="character-identity">
        <RouterLink to="/" class="icon-link" aria-label="返回工作室"><ArrowLeft :size="16" /></RouterLink>
        <div>
          <div class="name-row">
            <h1 class="character-name av-title">{{ record.name }}</h1>
            <span class="av-pill">一图生成</span>
            <span v-if="generatedExpressions" class="av-pill">模型表情 {{ generatedExpressions }}/{{ EXPRESSION_KINDS.length }}</span>
            <span v-if="mouthArt.length" class="av-pill">模型口型 {{ mouthArt.length }}/3</span>
            <span class="av-pill is-ok"><span class="live-dot" /> 本地运行</span>
          </div>
          <p class="character-sub">{{ record.persona.occupation }} · {{ record.persona.speech.tone }}</p>
        </div>
      </div>
      <div class="character-actions">
        <RouterLink :to="`/character/${record.id}/edit`">
          <BaseButton size="sm"><template #icon><Pencil :size="14" /></template>编辑人设</BaseButton>
        </RouterLink>
        <BaseButton size="sm" :loading="exporting" @click="exportZip">
          <template #icon><FileArchive :size="14" /></template>
          导出 ZIP
        </BaseButton>
      </div>
    </header>

    <div class="character-main">
      <section class="stage-shell" :style="{ background }">
        <div class="stage-topline">
          <span class="stage-label"><span class="live-dot" /> STAGE / 2.5D</span>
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
        <FaceStage
          ref="stage"
          :rig="rig"
          :rest="rest"
          :rest-closed="restClosed"
          :art="art"
          :mouths="stagedMouths"
        />
        <div class="stage-controls">
          <button type="button" class="stage-control" @click="blinkOnce">
            <Zap :size="14" /> 眨眼
          </button>
          <button type="button" class="stage-control" :class="{ 'is-on': eyesHeld }" @click="toggleEyesHeld">
            {{ eyesHeld ? '闭着眼' : '闭眼' }}
          </button>
          <button type="button" class="stage-control" @click="trySample">
            <Music :size="14" /> 试音
          </button>
          <span class="stage-divider" />
          <button
            v-for="item in EXPRESSIONS"
            :key="item.id"
            type="button"
            class="stage-control"
            :class="{ 'is-on': expression === item.id }"
            :disabled="!expressionReady(item.id)"
            :title="expressionReady(item.id) ? '' : '这个表情还没有生成图'"
            @click="setExpression(item.id)"
          >
            {{ item.label }}
          </button>
          <span class="stage-divider" />
          <button
            type="button"
            class="stage-control"
            :class="{ 'is-on': !!generatedExpressions }"
            :disabled="generating !== '' || !artProvider"
            :title="artProvider ? '让生图模型重画嘴、眉毛和脸颊，替换现在的程序绘制' : '需要配置支持参考图编辑的图像服务商'"
            @click="makeExpressionArt"
          >
            <Sparkles :size="14" />
            {{ generating && generating !== 'mouth' ? '生成中…' : generatedExpressions ? '重做表情' : '生成表情' }}
          </button>
          <button
            type="button"
            class="stage-control"
            :class="{ 'is-on': mouthArt.length > 0 && mouthMode === 'model' }"
            :disabled="generating !== '' || !artProvider"
            :title="artProvider ? '让生图模型画三张说话口型，说话时按响度淡入' : '需要配置支持参考图编辑的图像服务商'"
            @click="makeMouthArt"
          >
            <AudioLines :size="14" />
            {{ generating === 'mouth' ? '生成中…' : mouthArt.length ? '重做口型' : '生成口型' }}
          </button>
          <button
            v-if="mouthArt.length"
            type="button"
            class="stage-control"
            :class="{ 'is-on': mouthMode === 'model' }"
            :title="mouthMode === 'model' ? '切回程序画的嘴' : '用模型生成的口型'"
            @click="setMouthMode(mouthMode === 'model' ? 'procedural' : 'model')"
          >
            口型：{{ mouthMode === 'model' ? '模型' : '程序' }}
          </button>
        </div>
        <span v-if="speaking" class="speaking-badge"><span class="live-dot" /> 正在说话</span>
        <p v-if="artNote" class="stage-note">{{ artNote }}</p>
      </section>

      <CharacterChatPanel
        v-model:tts="ttsEnabled"
        class="chat"
        :character-id="record.id"
        :persona="record.persona"
        :tts-ready="ttsReady"
        :tts-issue="ttsIssue"
        :speaking="speaking"
        @reply="speakText"
        @stop="stopSpeech"
      />
    </div>

    <p class="character-footnote">形象和声音是表现层；角色只保存在本机。口型只看声音，不看文字。</p>
  </div>
</template>

<style scoped>
.character-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.character-loading,
.character-missing {
  min-height: 50vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  text-align: center;
  color: var(--av-muted);
}

.character-missing h1 {
  font-size: 30px;
}

.legacy-picture {
  max-width: 280px;
  max-height: 46vh;
  border-radius: var(--av-radius);
  background: rgba(255, 255, 255, 0.04);
}

.legacy-actions {
  display: flex;
  gap: 10px;
}

.spin {
  animation: spin 900ms linear infinite;
}

.character-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px;
}

.character-identity {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.icon-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  border: 1px solid var(--av-border);
  background: rgba(255, 255, 255, 0.03);
  color: var(--av-muted);
  flex-shrink: 0;
}

.icon-link:hover {
  color: var(--av-text);
  border-color: var(--av-border-strong);
}

.name-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.character-name {
  font-size: clamp(27px, 3.4vw, 38px);
  line-height: 1.15;
}

.character-sub {
  color: var(--av-muted);
  font-size: 12px;
  margin-top: 4px;
}

.live-dot {
  display: inline-block;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--av-success);
  box-shadow: 0 0 8px rgba(94, 234, 212, 0.65);
}

.character-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.character-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 390px;
  gap: 16px;
  align-items: stretch;
}

.stage-shell {
  position: relative;
  height: min(72vh, 760px);
  min-height: 480px;
  overflow: hidden;
  border-radius: var(--av-radius-lg);
  border: 1px solid var(--av-border);
  box-shadow: var(--av-shadow-soft);
}

.chat {
  height: min(72vh, 760px);
}

.stage-topline {
  position: absolute;
  z-index: 5;
  top: 14px;
  left: 16px;
  right: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.stage-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--av-faint);
  font-size: 9px;
  letter-spacing: 0.16em;
}

.swatches {
  display: flex;
  gap: 6px;
}

.swatch {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  border: 2px solid var(--av-border-strong);
  cursor: pointer;
}

.swatch.is-on {
  border-color: var(--av-accent);
}

.stage-controls {
  position: absolute;
  z-index: 6;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: 20px;
  border: 1px solid var(--av-border-strong);
  background: rgba(10, 15, 24, 0.7);
  backdrop-filter: blur(14px);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.28);
}

.stage-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--av-muted);
  font-size: 10.5px;
  white-space: nowrap;
}

.stage-control:hover {
  color: var(--av-text);
  background: rgba(255, 255, 255, 0.06);
}

.stage-control:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.stage-control:disabled:hover {
  color: var(--av-muted);
  background: transparent;
}

.stage-control.is-on {
  color: var(--av-text);
  background: rgba(255, 255, 255, 0.12);
}

.stage-divider {
  width: 1px;
  height: 14px;
  background: var(--av-border-strong);
}

.speaking-badge {
  position: absolute;
  z-index: 6;
  right: 16px;
  bottom: 20px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border-radius: 999px;
  border: 1px solid rgba(94, 234, 212, 0.18);
  background: rgba(10, 15, 24, 0.68);
  color: var(--av-success);
  font-size: 10px;
  backdrop-filter: blur(10px);
}

.stage-note {
  position: absolute;
  z-index: 5;
  left: 16px;
  bottom: 20px;
  max-width: 46%;
  padding: 5px 9px;
  border-radius: 10px;
  background: rgba(10, 15, 24, 0.6);
  color: var(--av-muted);
  font-size: 10px;
  line-height: 1.5;
  backdrop-filter: blur(10px);
}

.character-footnote {
  color: var(--av-faint);
  font-size: 10px;
  text-align: center;
  line-height: 1.6;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 980px) {
  .character-main {
    grid-template-columns: 1fr;
  }

  .stage-shell {
    height: 460px;
    min-height: 420px;
  }

  .chat {
    height: 560px;
  }

  .character-head {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
