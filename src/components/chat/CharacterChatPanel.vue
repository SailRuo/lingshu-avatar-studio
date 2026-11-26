<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { Eraser, MessageSquareText, Send, Square, Volume2, VolumeX } from 'lucide-vue-next'
import type { Persona } from '../../types/persona'
import { useProviderStore } from '../../stores/useProviderStore'
import { useUiStore } from '../../stores/useUiStore'
import { sendChat } from '../../services/chat/chatService'
import { appendChat, clearChat, loadChat, saveChat, type StoredChatTurn } from '../../services/chat/chatMemory'
import { userMessageForError } from '../../services/providers/http'
import BaseButton from '../ui/BaseButton.vue'
import Modal from '../ui/Modal.vue'

const props = defineProps<{
  characterId: string
  persona: Persona
  ttsReady: boolean
  /** Why the character stays silent, when it does. */
  ttsIssue: string
  speaking: boolean
}>()

const tts = defineModel<boolean>('tts', { required: true })

const emit = defineEmits<{
  /** A finished reply, ready to be spoken. */
  reply: [text: string]
  /** The user stopped everything; speech should stop too. */
  stop: []
}>()

const providers = useProviderStore()
const ui = useUiStore()

const messagesEl = ref<HTMLElement | null>(null)
const messages = ref<StoredChatTurn[]>([])
const prompt = ref('')
const sending = ref(false)
const streamText = ref('')
const errorText = ref('')
const showClear = ref(false)
let controller: AbortController | null = null

const chatProvider = computed(() => providers.roleProvider('chat'))
const chatModel = computed(() => providers.roleModel('chat'))
const chatReady = computed(
  () =>
    !!chatProvider.value &&
    providers.hasKey(chatProvider.value.id) &&
    !!chatProvider.value.baseUrl &&
    !!chatModel.value,
)
const greeting = computed(() => props.persona.greeting ?? '')

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

function scrollToBottom() {
  void nextTick(() => {
    const el = messagesEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function seedGreeting(): StoredChatTurn[] {
  const existing = loadChat(props.characterId)
  if (existing.length) return existing
  if (!props.persona.greeting?.trim()) return []
  return appendChat(props.characterId, { role: 'assistant', text: props.persona.greeting })
}

async function sendMessage() {
  const text = prompt.value.trim()
  if (!text || sending.value) return
  if (!chatReady.value || !chatProvider.value) {
    ui.notify('先在服务商设置里绑定一个带 Key 的多模态智能体。', 'error', 6000)
    return
  }
  const apiKey = await providers.getKey(chatProvider.value.id)
  if (!apiKey) {
    ui.notify('没有读取到智能体的 Key。', 'error')
    return
  }
  emit('stop')
  const id = props.characterId
  const before = messages.value.map(({ role, text: content }) => ({ role, text: content }))
  prompt.value = ''
  errorText.value = ''
  messages.value = appendChat(id, { role: 'user', text })
  messages.value = appendChat(id, { role: 'assistant', text: '' })
  streamText.value = ''
  sending.value = true
  scrollToBottom()
  controller = new AbortController()
  const current = controller
  try {
    const full = await sendChat({
      provider: chatProvider.value,
      apiKey,
      model: chatModel.value,
      persona: props.persona,
      history: before,
      userText: text,
      signal: current.signal,
      onDelta: (delta) => {
        streamText.value += delta
        const last = messages.value[messages.value.length - 1]
        if (last) last.text = streamText.value
        scrollToBottom()
      },
    })
    if (current.signal.aborted) return
    const finalText = full.trim() || streamText.value.trim()
    const last = messages.value[messages.value.length - 1]
    if (last) last.text = finalText
    if (!finalText) {
      messages.value = messages.value.slice(0, -1)
      errorText.value = '模型没有返回内容。'
    } else {
      saveChat(id, messages.value)
      emit('reply', finalText)
    }
    scrollToBottom()
  } catch (err) {
    if (!current.signal.aborted) {
      const last = messages.value[messages.value.length - 1]
      if (last && !last.text.trim()) messages.value = messages.value.slice(0, -1)
      else saveChat(id, messages.value)
      errorText.value = userMessageForError(err)
      ui.notify(errorText.value, 'error', 6500)
    }
  } finally {
    if (controller === current) {
      controller = null
      sending.value = false
    }
  }
}

function stopAll() {
  controller?.abort()
  controller = null
  sending.value = false
  emit('stop')
  const last = messages.value[messages.value.length - 1]
  if (last?.role === 'assistant' && !last.text.trim()) messages.value = messages.value.slice(0, -1)
  saveChat(props.characterId, messages.value)
}

function clearHistory() {
  clearChat(props.characterId)
  messages.value = props.persona.greeting?.trim()
    ? appendChat(props.characterId, { role: 'assistant', text: props.persona.greeting })
    : []
  showClear.value = false
  emit('stop')
  scrollToBottom()
  ui.notify('聊天记录已清空', 'info')
}

onMounted(() => {
  messages.value = seedGreeting()
  scrollToBottom()
})

onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <aside class="chat-panel">
    <header class="chat-head">
      <div>
        <p class="chat-title">和 {{ persona.displayName }} 说话</p>
        <p class="chat-provider">
          <template v-if="chatProvider">
            {{ chatProvider.label }} · {{ chatModel || '未填模型' }}
            <span v-if="!chatReady" class="provider-warn">缺 Key</span>
          </template>
          <template v-else>未绑定智能体</template>
        </p>
      </div>
      <div class="chat-head-actions">
        <button
          type="button"
          class="tts-toggle"
          :class="{ 'is-on': tts && ttsReady }"
          :disabled="!ttsReady"
          :aria-pressed="tts && ttsReady"
          @click="tts = !tts"
        >
          <Volume2 v-if="tts && ttsReady" :size="14" />
          <VolumeX v-else :size="14" />
          语音
        </button>
        <button type="button" class="icon-link" aria-label="清空聊天" @click="showClear = true">
          <Eraser :size="15" />
        </button>
      </div>
    </header>

    <div v-if="!chatReady" class="chat-setup">
      <MessageSquareText :size="18" />
      <div>
        <p>还没有可用的多模态智能体。</p>
        <RouterLink to="/settings/providers" class="av-link">去绑定服务商</RouterLink>
      </div>
    </div>

    <div v-else-if="ttsIssue" class="chat-setup is-warn">
      <VolumeX :size="18" />
      <div>
        <p>{{ ttsIssue }}</p>
        <RouterLink to="/settings/providers" class="av-link">去配置语音服务商</RouterLink>
      </div>
    </div>

    <div ref="messagesEl" class="chat-messages">
      <div
        v-for="(message, index) in messages"
        :key="`${message.ts}-${index}`"
        class="chat-message"
        :class="`is-${message.role}`"
      >
        <div class="message-meta">
          <span>{{ message.role === 'user' ? '你' : persona.displayName }}</span>
          <span>{{ formatTime(message.ts) }}</span>
        </div>
        <div class="message-bubble">
          <span v-if="message.text">{{ message.text }}</span>
          <span v-else-if="sending && index === messages.length - 1" class="typing-dots" aria-label="正在输入">
            <i /><i /><i />
          </span>
        </div>
      </div>
      <div v-if="errorText" class="chat-error">{{ errorText }}</div>
    </div>

    <div v-if="greeting && !messages.length" class="chat-greeting">{{ greeting }}</div>

    <footer class="composer">
      <textarea
        v-model="prompt"
        class="composer-input"
        rows="2"
        :placeholder="chatReady ? '说点什么…' : '先配置智能体'"
        :disabled="!chatReady"
        @keydown.enter.exact.prevent="sendMessage"
      />
      <div class="composer-foot">
        <span class="composer-hint">Enter 发送 · Shift+Enter 换行</span>
        <div class="composer-actions">
          <BaseButton v-if="sending || speaking" size="sm" variant="danger" @click="stopAll">
            <template #icon><Square :size="12" /></template>
            停止
          </BaseButton>
          <BaseButton
            size="sm"
            variant="primary"
            :loading="sending"
            :disabled="!prompt.trim() || !chatReady"
            @click="sendMessage"
          >
            <template #icon><Send :size="13" /></template>
            发送
          </BaseButton>
        </div>
      </div>
    </footer>

    <Modal :open="showClear" title="清空聊天记录" width="420px" @close="showClear = false">
      <p class="delete-copy">会清空这个角色的本地对话记录，不影响人设和形象。</p>
      <template #footer>
        <BaseButton size="sm" @click="showClear = false">取消</BaseButton>
        <BaseButton size="sm" variant="danger" @click="clearHistory">清空</BaseButton>
      </template>
    </Modal>
  </aside>
</template>

<style scoped>
.chat-panel {
  height: 100%;
  min-height: 480px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: var(--av-radius-lg);
  border: 1px solid var(--av-border);
  background: var(--av-panel);
  backdrop-filter: blur(16px);
}

.chat-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 15px 16px 12px;
  border-bottom: 1px solid var(--av-border);
}

.chat-title {
  font-family: var(--av-font-serif);
  font-size: 16px;
}

.chat-provider {
  color: var(--av-faint);
  font-size: 10px;
  margin-top: 3px;
}

.provider-warn {
  color: var(--av-warning);
  margin-left: 5px;
}

.chat-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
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

.tts-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 9px;
  border-radius: 999px;
  border: 1px solid var(--av-border);
  background: transparent;
  color: var(--av-muted);
  font-size: 10px;
}

.tts-toggle.is-on {
  color: var(--av-success);
  border-color: rgba(94, 234, 212, 0.22);
  background: var(--av-success-soft);
}

.tts-toggle:disabled {
  opacity: 0.45;
}

.chat-setup {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin: 12px 14px 0;
  padding: 10px 12px;
  border-radius: 11px;
  border: 1px solid rgba(224, 164, 92, 0.18);
  background: var(--av-accent-soft);
  color: var(--av-text-soft);
  font-size: 11.5px;
}

.chat-setup.is-warn {
  border-color: rgba(251, 191, 36, 0.2);
  background: rgba(251, 191, 36, 0.05);
}

.chat-setup svg {
  color: var(--av-accent);
  flex-shrink: 0;
  margin-top: 1px;
}

.chat-setup.is-warn svg {
  color: var(--av-warning);
}

.chat-messages {
  flex: 1;
  overflow: auto;
  padding: 14px 14px 8px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.chat-message {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 92%;
}

.chat-message.is-user {
  align-self: flex-end;
  align-items: flex-end;
}

.chat-message.is-assistant {
  align-self: flex-start;
}

.message-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--av-faint);
  font-size: 9px;
}

.message-bubble {
  padding: 9px 12px;
  border-radius: 14px;
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}

.is-assistant .message-bubble {
  border: 1px solid var(--av-border);
  background: rgba(255, 255, 255, 0.035);
  border-top-left-radius: 5px;
  color: var(--av-text-soft);
}

.is-user .message-bubble {
  border: 1px solid rgba(224, 164, 92, 0.18);
  background: var(--av-accent-soft);
  border-top-right-radius: 5px;
  color: var(--av-text);
}

.typing-dots {
  display: inline-flex;
  gap: 3px;
  padding: 3px 0;
}

.typing-dots i {
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: var(--av-muted);
  animation: typing 1s infinite ease-in-out;
}

.typing-dots i:nth-child(2) {
  animation-delay: 120ms;
}

.typing-dots i:nth-child(3) {
  animation-delay: 240ms;
}

.chat-error {
  align-self: center;
  color: var(--av-danger);
  font-size: 11px;
  text-align: center;
  padding: 6px 10px;
}

.chat-greeting {
  margin: 0 14px 10px;
  padding: 10px 12px;
  border-radius: 11px;
  border: 1px dashed var(--av-border);
  color: var(--av-muted);
  font-size: 11px;
  text-align: center;
}

.composer {
  padding: 10px 12px 12px;
  border-top: 1px solid var(--av-border);
  background: rgba(8, 12, 19, 0.35);
}

.composer-input {
  width: 100%;
  resize: none;
  border: 1px solid var(--av-border);
  border-radius: 13px;
  background: rgba(5, 9, 15, 0.5);
  color: var(--av-text);
  padding: 10px 12px;
  font-size: 12.5px;
  line-height: 1.6;
  outline: none;
}

.composer-input:focus {
  border-color: rgba(224, 164, 92, 0.45);
  box-shadow: 0 0 0 3px rgba(224, 164, 92, 0.08);
}

.composer-input:disabled {
  opacity: 0.55;
}

.composer-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 8px;
}

.composer-hint {
  color: var(--av-faint);
  font-size: 9px;
}

.composer-actions {
  display: flex;
  gap: 6px;
}

.delete-copy {
  color: var(--av-text-soft);
  font-size: 13px;
  line-height: 1.7;
}

@keyframes typing {
  0%,
  60%,
  100% {
    transform: translateY(0);
    opacity: 0.45;
  }
  30% {
    transform: translateY(-3px);
    opacity: 1;
  }
}
</style>
