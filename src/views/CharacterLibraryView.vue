<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { ArrowRight, Plus, Sparkles, Trash2, Upload } from 'lucide-vue-next'
import type { CharacterMeta } from '../types/character'
import { useCharacterStore } from '../stores/useCharacterStore'
import { useUiStore } from '../stores/useUiStore'
import { importCharacterZip } from '../services/pack/importZip'
import {
  clearCreateDraft,
  loadCreateDraftMeta,
  type CreateDraftMeta,
} from '../services/storage/createDraft'
import BaseButton from '../components/ui/BaseButton.vue'
import EmptyState from '../components/ui/EmptyState.vue'
import Modal from '../components/ui/Modal.vue'

const router = useRouter()
const characters = useCharacterStore()
const ui = useUiStore()

const fileInput = ref<HTMLInputElement | null>(null)
const deleteTarget = ref<CharacterMeta | null>(null)
const deleteDraft = ref(false)
const draft = ref<CreateDraftMeta | null>(null)
const importing = ref(false)
/** Cards whose stored thumbnail cannot be decoded fall back to the placeholder. */
const failedThumbs = ref<Set<string>>(new Set())

const isEmpty = computed(() => !characters.characters.length && !draft.value)

function onThumbError(id: string): void {
  failedThumbs.value = new Set([...failedThumbs.value, id])
}

function tierLabel(tier: CharacterMeta['tier']): string {
  return tier === 'face25d' ? '一图生成' : '旧版'
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}

async function onImport(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importing.value = true
  try {
    const record = await importCharacterZip(file)
    await characters.save(record)
    ui.notify('角色包已导入', 'success')
    router.push(`/character/${record.id}`)
  } catch (err) {
    ui.notify(err instanceof Error ? err.message : '导入失败', 'error', 6000)
  } finally {
    importing.value = false
  }
}

async function confirmDelete() {
  if (deleteDraft.value) {
    await clearCreateDraft()
    if (draft.value?.thumbnailUrl) URL.revokeObjectURL(draft.value.thumbnailUrl)
    draft.value = null
    deleteDraft.value = false
    ui.notify('草稿已删除', 'success')
    return
  }
  if (!deleteTarget.value) return
  await characters.remove(deleteTarget.value.id)
  ui.notify('角色已删除', 'success')
  deleteTarget.value = null
}

onMounted(async () => {
  await characters.load()
  draft.value = await loadCreateDraftMeta()
})

onBeforeUnmount(() => {
  if (draft.value?.thumbnailUrl) URL.revokeObjectURL(draft.value.thumbnailUrl)
})
</script>

<template>
  <div class="library-page">
    <header class="page-head">
      <div>
        <p class="av-kicker">Local library</p>
        <h1 class="av-title page-title">
          角色库
          <span v-if="characters.characters.length || draft" class="count-pill">
            {{ characters.characters.length + (draft ? 1 : 0) }}
          </span>
        </h1>
        <p class="page-desc">
          所有角色都保存在本机；未完成的草稿也会出现在这里，点开就能继续。
        </p>
      </div>
      <div class="page-actions">
        <BaseButton size="sm" @click="fileInput?.click()">
          <template #icon><Upload :size="14" /></template>
          导入
        </BaseButton>
        <RouterLink to="/create">
          <BaseButton size="sm" variant="primary">
            <template #icon><Plus :size="14" /></template>
            新建角色
          </BaseButton>
        </RouterLink>
      </div>
    </header>

    <div v-if="characters.loading" class="character-grid">
      <span v-for="index in 4" :key="index" class="loading-card" />
    </div>

    <EmptyState
      v-else-if="isEmpty"
      title="还没有角色"
      description="选一张正脸立绘或照片，确认一下五官，TA 就能开口说话。"
    >
      <RouterLink to="/create">
        <BaseButton variant="primary">
          <template #icon><Sparkles :size="15" /></template>
          创建第一个角色
        </BaseButton>
      </RouterLink>
    </EmptyState>

    <div v-else class="character-grid">
      <RouterLink v-if="draft" to="/create" class="character-card is-draft">
        <div class="character-thumb">
          <img :src="draft.thumbnailUrl" :alt="draft.name" />
          <span class="tier-badge is-draft-badge">草稿 · {{ draft.stepLabel }}</span>
        </div>
        <div class="character-meta">
          <div>
            <h3 class="character-name">{{ draft.name }}</h3>
            <p class="character-date">{{ formatDate(draft.savedAt) }} 保存 · 点开继续</p>
          </div>
          <span class="character-enter"><ArrowRight :size="15" /></span>
        </div>
        <button
          type="button"
          class="character-delete"
          aria-label="删除草稿"
          @click.prevent.stop="deleteDraft = true"
        >
          <Trash2 :size="14" />
        </button>
      </RouterLink>

      <RouterLink
        v-for="character in characters.characters"
        :key="character.id"
        :to="`/character/${character.id}`"
        class="character-card"
      >
        <div class="character-thumb">
          <img
            v-if="character.thumbnailUrl && !failedThumbs.has(character.id)"
            :src="character.thumbnailUrl"
            :alt="character.name"
            @error="onThumbError(character.id)"
          />
          <span v-else class="character-placeholder"><Sparkles :size="22" /></span>
          <span class="tier-badge">{{ tierLabel(character.tier) }}</span>
        </div>
        <div class="character-meta">
          <div>
            <h3 class="character-name">{{ character.name }}</h3>
            <p class="character-date">{{ formatDate(character.updatedAt) }} 更新</p>
          </div>
          <span class="character-enter"><ArrowRight :size="15" /></span>
        </div>
        <button
          type="button"
          class="character-delete"
          :aria-label="`删除 ${character.name}`"
          @click.prevent.stop="deleteTarget = character"
        >
          <Trash2 :size="14" />
        </button>
      </RouterLink>
    </div>

    <input
      ref="fileInput"
      type="file"
      accept=".zip,application/zip"
      class="hidden-input"
      @change="onImport"
    />

    <Modal
      :open="!!deleteTarget || deleteDraft"
      :title="deleteDraft ? '删除草稿' : '删除角色'"
      width="420px"
      @close="deleteTarget = null; deleteDraft = false"
    >
      <p v-if="deleteDraft" class="delete-copy">确定删除这份未完成的草稿吗？无法撤销。</p>
      <p v-else class="delete-copy">
        确定删除「{{ deleteTarget?.name }}」吗？图层、绑定与人设会一起从本机移除，无法撤销。
      </p>
      <template #footer>
        <BaseButton size="sm" @click="deleteTarget = null; deleteDraft = false">取消</BaseButton>
        <BaseButton size="sm" variant="danger" @click="confirmDelete">删除</BaseButton>
      </template>
    </Modal>

    <div v-if="importing" class="importing-mask">正在导入角色包…</div>
  </div>
</template>

<style scoped>
.library-page {
  display: flex;
  flex-direction: column;
  gap: 26px;
}

.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 20px;
}

.page-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 30px;
  margin-top: 6px;
}

.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--av-border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--av-muted);
  font-family: var(--av-font-sans);
  font-size: 11px;
  font-weight: 600;
}

.page-desc {
  max-width: 560px;
  margin-top: 8px;
  color: var(--av-muted);
  font-size: 13px;
  line-height: 1.7;
}

.page-actions {
  display: flex;
  gap: 8px;
}

.character-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 18px;
}

.character-card {
  position: relative;
  overflow: hidden;
  border-radius: var(--av-radius);
  border: 1px solid var(--av-border);
  background: var(--av-panel);
  transition: transform 170ms ease, border-color 170ms ease, box-shadow 170ms ease;
}

.character-card:hover {
  transform: translateY(-3px);
  border-color: rgba(224, 164, 92, 0.28);
  box-shadow: 0 24px 50px rgba(0, 0, 0, 0.25);
}

.character-thumb {
  position: relative;
  aspect-ratio: 4 / 5;
  overflow: hidden;
  background:
    radial-gradient(circle at 50% 40%, rgba(224, 164, 92, 0.12), transparent 50%),
    linear-gradient(180deg, #121a27, #0b1018);
}

.character-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 18%;
  transition: transform 400ms ease;
}

.character-card:hover .character-thumb img {
  transform: scale(1.025);
}

.character-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--av-faint);
}

.tier-badge {
  position: absolute;
  left: 12px;
  top: 12px;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(8, 12, 19, 0.62);
  backdrop-filter: blur(8px);
  color: var(--av-text-soft);
  font-size: 10px;
}

.character-card.is-draft {
  border-color: rgba(224, 164, 92, 0.28);
}

.tier-badge.is-draft-badge {
  border-color: rgba(224, 164, 92, 0.35);
  color: var(--av-accent-strong);
}

.character-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 15px 15px;
}

.character-meta > div {
  min-width: 0;
}

.character-name {
  font-family: var(--av-font-serif);
  font-size: 17px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.character-date {
  color: var(--av-faint);
  font-size: 10px;
  margin-top: 2px;
}

.character-enter {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 1px solid var(--av-border);
  color: var(--av-muted);
}

.character-delete {
  position: absolute;
  right: 11px;
  top: 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: rgba(8, 12, 19, 0.55);
  color: var(--av-muted);
  opacity: 0;
  transition: opacity 150ms ease, color 150ms ease;
}

.character-card:hover .character-delete {
  opacity: 1;
}

.character-delete:hover {
  color: var(--av-danger);
}

.loading-card {
  aspect-ratio: 4 / 5;
  border-radius: var(--av-radius);
  border: 1px solid var(--av-border);
  background: linear-gradient(100deg, rgba(255, 255, 255, 0.03), rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0.03));
  background-size: 200% 100%;
  animation: shimmer 1.5s infinite linear;
}

.hidden-input {
  display: none;
}

.delete-copy {
  color: var(--av-text-soft);
  font-size: 13px;
  line-height: 1.7;
}

.importing-mask {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(4, 7, 12, 0.62);
  backdrop-filter: blur(6px);
  color: var(--av-text-soft);
  font-size: 13px;
}

@keyframes shimmer {
  to {
    background-position: -200% 0;
  }
}

@media (max-width: 1240px) {
  .character-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 980px) {
  .character-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 560px) {
  .character-grid {
    grid-template-columns: 1fr;
  }

  .page-title {
    font-size: 26px;
  }
}
</style>
