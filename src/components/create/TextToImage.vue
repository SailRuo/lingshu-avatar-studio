<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { Check, ChevronDown, LoaderCircle, Sparkles, Square, Wand2 } from 'lucide-vue-next'
import BaseButton from '../ui/BaseButton.vue'
import Field from '../ui/Field.vue'
import type { CharacterSpec } from '../../types/character'
import { useProviderStore } from '../../stores/useProviderStore'
import { buildBasePrompt } from '../../services/agent/prompts'
import { generateImage } from '../../services/providers/image'
import { aspectToSize } from '../../services/providers/imageSizes'
import { userMessageForError } from '../../services/providers/http'
import { providerNeedsUserProxy } from '../../services/platform/runtime'

const emit = defineEmits<{ generated: [image: Blob, spec: CharacterSpec] }>()

const providers = useProviderStore()

const styleOptions = [
  { value: 'soft anime cel shading, warm cinematic light', label: '柔和动画赛璐璐 · 暖光' },
  { value: 'clean anime cel shading, crisp line art, cool light', label: '清爽动画赛璐璐 · 冷光' },
  { value: 'semi-realistic anime illustration, soft painterly light', label: '半写实动画插画' },
  { value: 'chibi anime character, cute proportions, soft colors', label: 'Q 版角色' },
]

type Preset = Omit<CharacterSpec, 'seed' | 'aspect'> & { id: string; tagline: string; swatch: string }

const presets: Preset[] = [
  {
    id: 'record-store',
    name: '青岚',
    tagline: '深夜唱片店主',
    description:
      '一位总在深夜整理旧唱片的年轻店主，安静、敏锐，偶尔有点毒舌。熟悉每张唱片背后的故事，对陌生人保持距离，却会为真正喜欢音乐的人留一盏灯。',
    style: 'soft anime cel shading, warm cinematic light',
    palette: '墨蓝、暖金、米白',
    hair: '黑色短发，额前碎发',
    eyes: '琥珀色眼睛，眼尾微垂',
    outfit: '深色高领毛衣，肩上披着旧外套',
    swatch: 'linear-gradient(135deg, #26324d, #d3a052)',
  },
  {
    id: 'night-courier',
    name: '岚',
    tagline: '雨夜信使',
    description:
      '穿梭在霓虹雨幕里的城市信使，话少、动作快，把秘密送到该去的地方。外表冷淡，实际上会偷偷照顾巷子里的流浪猫。',
    style: 'clean anime cel shading, crisp line art, cool light',
    palette: '霓虹青、雨夜蓝、信号橙',
    hair: '银灰色短发，侧边一道蓝色挑染',
    eyes: '冰蓝色眼睛，目光锐利',
    outfit: '黑色机能风夹克，半透明雨披，腰间斜挎邮包',
    swatch: 'linear-gradient(135deg, #123245, #34d6c1)',
  },
  {
    id: 'garden-musician',
    name: '疏影',
    tagline: '旧园琴师',
    description: '独居在旧园林里的琴师，性情温润，却像藏着一桩不愿提起的旧事。月夜会在水榭抚琴，很少见客。',
    style: 'semi-realistic anime illustration, soft painterly light',
    palette: '月白、黛青、浅金',
    hair: '及腰墨发，松挽发髻，插一支白玉簪',
    eyes: '浅茶色眼睛，神情温和',
    outfit: '月白交领长衫，外披黛青薄纱',
    swatch: 'linear-gradient(135deg, #e8e2d2, #667d72)',
  },
  {
    id: 'seaside-barista',
    name: '小栗',
    tagline: '海边咖啡师',
    description: '海边小咖啡店的店员，笑起来很亮，喜欢给客人推荐当天的心情特调。对海风和甜点都没有抵抗力。',
    style: 'soft anime cel shading, warm cinematic light',
    palette: '奶油白、焦糖棕、海盐蓝',
    hair: '焦糖色微卷短发，别着贝壳发夹',
    eyes: '蜜糖色眼睛，笑起来弯成月牙',
    outfit: '米色针织开衫，白色围裙，袖口挽起',
    swatch: 'linear-gradient(135deg, #f4e6d0, #b47a4c)',
  },
]

const spec = reactive<CharacterSpec>({
  name: '',
  description: '',
  style: styleOptions[0].value,
  hair: '',
  eyes: '',
  outfit: '',
  palette: '',
  aspect: '3:4',
})
const activePreset = ref('')
const showMore = ref(false)
const showPrompt = ref(false)
const busy = ref(false)
const error = ref('')
let abort: AbortController | null = null

const provider = computed(() => providers.roleProvider('image'))
const ready = computed(() => providers.isRoleReady('image'))
const prompt = computed(() => buildBasePrompt(spec))

function applyPreset(preset: Preset): void {
  Object.assign(spec, { ...preset, aspect: '3:4' })
  activePreset.value = preset.id
}

async function generate(): Promise<void> {
  const current = provider.value
  if (!current || !spec.description.trim() || busy.value) return
  error.value = ''
  busy.value = true
  abort = new AbortController()
  try {
    const apiKey = await providers.getKey(current.id)
    if (!apiKey) throw new Error('没有读取到生图 Key，请到服务商设置里重新保存。')
    const result = await generateImage({
      provider: current,
      apiKey,
      prompt: prompt.value,
      size: aspectToSize(spec.aspect, current),
      transparent: false,
      signal: abort.signal,
      modelOverride: providers.roleModel('image') || undefined,
    })
    emit('generated', result.blob, { ...spec })
  } catch (err) {
    if (!abort?.signal.aborted) error.value = userMessageForError(err)
  } finally {
    busy.value = false
    abort = null
  }
}

function cancel(): void {
  abort?.abort()
}
</script>

<template>
  <div class="text-to-image">
    <p v-if="!ready" class="hint">
      先给「生图」绑定一个带 Key 的服务商。
      <RouterLink to="/settings/providers" class="link">去服务商设置</RouterLink>
    </p>
    <p v-else-if="providerNeedsUserProxy(provider)" class="hint">
      当前是网页版，这个生图服务商需要自备代理。可以下载桌面客户端，或换用能直连的服务商。
    </p>
    <div class="presets">
      <button
        v-for="preset in presets"
        :key="preset.id"
        type="button"
        class="preset"
        :class="{ 'is-on': activePreset === preset.id }"
        @click="applyPreset(preset)"
      >
        <span class="swatch" :style="{ background: preset.swatch }" aria-hidden="true" />
        <span class="preset-copy">
          <span class="preset-name">{{ preset.name }}</span>
          <span class="preset-tagline">{{ preset.tagline }}</span>
        </span>
        <Check v-if="activePreset === preset.id" :size="12" />
      </button>
    </div>
    <div class="grid">
      <Field label="名字" for-id="tti-name">
        <input id="tti-name" v-model="spec.name" class="av-input" placeholder="例如：青岚" maxlength="24" />
      </Field>
      <Field label="画风">
        <select v-model="spec.style" class="av-select">
          <option v-for="option in styleOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
      </Field>
    </div>
    <Field label="角色设定" for-id="tti-desc">
      <textarea
        id="tti-desc"
        v-model="spec.description"
        class="av-textarea"
        rows="3"
        placeholder="例如：一位总在深夜整理旧唱片的年轻店主，安静、敏锐，偶尔有点毒舌。"
      />
    </Field>
    <button type="button" class="toggle" @click="showMore = !showMore">
      更多外貌 <ChevronDown :size="14" :class="{ 'is-open': showMore }" />
    </button>
    <div v-if="showMore" class="grid">
      <Field label="发型"><input v-model="spec.hair" class="av-input" placeholder="例如：黑色短发，额前碎发" /></Field>
      <Field label="眼睛"><input v-model="spec.eyes" class="av-input" placeholder="例如：琥珀色眼睛，眼尾微垂" /></Field>
      <Field label="服装"><input v-model="spec.outfit" class="av-input" placeholder="例如：深色高领毛衣" /></Field>
      <Field label="配色"><input v-model="spec.palette" class="av-input" placeholder="例如：墨蓝、暖金、米白" /></Field>
    </div>
    <button type="button" class="toggle" @click="showPrompt = !showPrompt">
      <Wand2 :size="14" /> 查看生图 Prompt <ChevronDown :size="14" :class="{ 'is-open': showPrompt }" />
    </button>
    <pre v-if="showPrompt" class="prompt">{{ prompt }}</pre>
    <p v-if="error" class="error">{{ error }}</p>
    <div class="actions">
      <span class="cost">调用一次生图模型，费用由你的服务商账户结算。</span>
      <BaseButton v-if="busy" size="sm" @click="cancel"><template #icon><Square :size="13" /></template>取消</BaseButton>
      <BaseButton variant="primary" size="sm" :disabled="!ready || !spec.description.trim() || busy" @click="generate">
        <template #icon>
          <LoaderCircle v-if="busy" :size="14" class="spin" />
          <Sparkles v-else :size="14" />
        </template>
        {{ busy ? '正在生成…' : '生成这张图' }}
      </BaseButton>
    </div>
  </div>
</template>

<style scoped>
.text-to-image {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.hint {
  color: var(--av-text-soft);
  font-size: 13px;
}

.link {
  color: var(--av-accent);
}

.presets {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
}

.preset {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--av-border);
  border-radius: var(--av-radius-sm);
  background: transparent;
  color: var(--av-text);
  text-align: left;
}

.preset.is-on {
  border-color: var(--av-accent);
}

.swatch {
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: 6px;
}

.preset-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.preset-name {
  font-size: 13px;
}

.preset-tagline {
  color: var(--av-muted);
  font-size: 11px;
}

.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  border: 0;
  background: transparent;
  color: var(--av-text-soft);
  font-size: 12px;
}

.toggle .is-open {
  transform: rotate(180deg);
}

.prompt {
  max-height: 160px;
  overflow: auto;
  padding: 10px;
  border-radius: var(--av-radius-sm);
  background: rgba(0, 0, 0, 0.25);
  color: var(--av-text-soft);
  font-size: 11px;
  white-space: pre-wrap;
}

.error {
  color: var(--av-danger);
  font-size: 13px;
}

.actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.cost {
  margin-right: auto;
  color: var(--av-muted);
  font-size: 12px;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
