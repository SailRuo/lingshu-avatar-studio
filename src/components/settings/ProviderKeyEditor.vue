<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { Eye, EyeOff, LoaderCircle, Play, Trash2 } from 'lucide-vue-next'
import { useProviderStore } from '../../stores/useProviderStore'
import { useUiStore } from '../../stores/useUiStore'
import { testProviderConnection } from '../../services/providers/connectivity'
import { userMessageForError } from '../../services/providers/http'
import BaseButton from '../ui/BaseButton.vue'

const props = defineProps<{ providerId: string }>()

const providers = useProviderStore()
const ui = useUiStore()

const provider = computed(() => providers.providerById(props.providerId))
const hasKey = computed(() => (props.providerId ? providers.hasKey(props.providerId) : false))

const baseUrl = ref('')
const key = ref('')
const shown = ref(false)
const busy = ref(false)
const note = ref('')
const error = ref('')

watch(
  provider,
  (current) => {
    baseUrl.value = current?.baseUrl ?? ''
    key.value = ''
    note.value = ''
    error.value = ''
  },
  { immediate: true },
)

async function save() {
  const current = provider.value
  if (!current || busy.value) return
  const address = baseUrl.value.trim()
  if (!address) {
    error.value = '请填写服务商地址（Base URL）。'
    return
  }
  busy.value = true
  error.value = ''
  note.value = '正在测试联通…'
  try {
    const newKey = key.value.trim()
    providers.updateProvider(current.id, { baseUrl: address })
    if (newKey) await providers.saveKey(current.id, newKey)
    const apiKey = newKey || (await providers.getKey(current.id)) || ''
    if (!apiKey) {
      note.value = ''
      error.value = '还没有保存 API Key。'
      return
    }
    const result = await testProviderConnection({ ...current, baseUrl: address }, apiKey)
    note.value = result.message
    key.value = ''
    ui.notify('测试通过，Key 已保存到本机', 'success')
  } catch (err) {
    note.value = ''
    error.value = userMessageForError(err)
  } finally {
    busy.value = false
  }
}

async function removeKey() {
  if (!props.providerId || busy.value) return
  busy.value = true
  try {
    await providers.deleteKey(props.providerId)
    note.value = ''
    error.value = ''
    ui.notify('Key 已删除', 'info')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="key-editor">
    <label class="editor-field">
      <span>Base URL</span>
      <input v-model="baseUrl" class="av-input" :placeholder="provider?.baseUrl || 'https://…/v1'" />
    </label>

    <label class="editor-field">
      <span>API Key</span>
      <div class="key-row">
        <input
          v-model="key"
          class="av-input"
          :type="shown ? 'text' : 'password'"
          :placeholder="hasKey ? '已保存，输入新 Key 以替换' : '粘贴 API Key'"
          autocomplete="off"
          spellcheck="false"
        />
        <button
          type="button"
          class="key-eye"
          :aria-label="shown ? '隐藏 Key' : '显示 Key'"
          @click="shown = !shown"
        >
          <EyeOff v-if="shown" :size="14" />
          <Eye v-else :size="14" />
        </button>
      </div>
    </label>

    <div class="editor-actions">
      <BaseButton size="sm" variant="primary" :disabled="busy" @click="save">
        <template #icon>
          <LoaderCircle v-if="busy" :size="12" class="spin" />
          <Play v-else :size="12" />
        </template>
        {{ busy ? '测试中…' : '保存并测试' }}
      </BaseButton>
      <BaseButton v-if="hasKey" size="sm" :disabled="busy" @click="removeKey">
        <template #icon><Trash2 :size="12" /></template>
        删除
      </BaseButton>
      <RouterLink :to="`/settings/providers/${props.providerId}`" class="editor-link">
        更多设置
      </RouterLink>
    </div>

    <p v-if="note" class="editor-note">{{ note }}</p>
    <p v-if="error" class="editor-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.key-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid var(--av-border);
  background: rgba(5, 9, 15, 0.45);
}

.editor-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.editor-field > span {
  color: var(--av-muted);
  font-size: 9.5px;
}

.editor-field .av-input {
  padding: 7px 9px;
  font-size: 11px;
  border-radius: 8px;
}

.key-row {
  display: flex;
  align-items: center;
  gap: 5px;
}

.key-row .av-input {
  flex: 1;
  min-width: 0;
}

.key-eye {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 8px;
  border: 1px solid var(--av-border);
  background: transparent;
  color: var(--av-muted);
  cursor: pointer;
}

.key-eye:hover {
  color: var(--av-text);
}

.editor-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.editor-link {
  margin-left: auto;
  color: var(--av-accent);
  font-size: 10px;
  white-space: nowrap;
}

.editor-link:hover {
  text-decoration: underline;
}

.editor-note {
  color: var(--av-success);
  font-size: 10px;
  line-height: 1.55;
}

.editor-error {
  color: var(--av-danger);
  font-size: 10px;
  line-height: 1.55;
}

.spin {
  animation: spin 900ms linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
