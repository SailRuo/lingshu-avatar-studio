<script setup lang="ts">
import { onMounted } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { ArrowRight, Plus, ShieldCheck } from 'lucide-vue-next'
import type { ProviderRole } from '../types/provider'
import { useProviderStore } from '../stores/useProviderStore'
import RoleConfigCard from '../components/settings/RoleConfigCard.vue'
import BaseButton from '../components/ui/BaseButton.vue'

const router = useRouter()
const providers = useProviderStore()
const roles: ProviderRole[] = ['image', 'chat', 'tts']

function addCustom() {
  router.push('/settings/providers/new')
}

onMounted(async () => {
  await providers.refreshKeyPresence()
})
</script>

<template>
  <div class="settings-page">
    <header class="settings-head">
      <div>
        <p class="av-kicker">Providers</p>
        <h1 class="settings-title av-title">服务商与密钥</h1>
        <p class="settings-sub">模型请求由本机直接发出。密钥只保存在本机，不经过任何服务器。</p>
      </div>
      <BaseButton size="sm" @click="addCustom">
        <template #icon><Plus :size="14" /></template>
        添加服务商
      </BaseButton>
    </header>

    <section class="privacy-banner">
      <ShieldCheck :size="17" />
      <div>
        <p>桌面端把密钥存进系统安全存储；浏览器版存在本地 IndexedDB。两者都不会写入角色包、不会上传。</p>
        <p>任何能访问此设备配置的人都可能读取密钥，请使用限额 Key，不要在公用电脑保存。</p>
      </div>
    </section>

    <section class="role-section">
      <div class="section-head">
        <div>
          <p class="av-kicker">Usage</p>
          <h2 class="section-title">用途配置</h2>
        </div>
        <span class="av-muted section-note">服务商只保存地址和 Key；生图、智能体、语音分别选服务商与模型</span>
      </div>
      <div class="role-grid">
        <RoleConfigCard v-for="role in roles" :key="role" :role="role" />
      </div>
    </section>

    <RouterLink to="/settings/general" class="general-link">
      存储、隐私与数据清理 <ArrowRight :size="13" />
    </RouterLink>
  </div>
</template>

<style scoped>
.settings-page {
  display: flex;
  flex-direction: column;
  gap: 26px;
}

.settings-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
}

.settings-title {
  font-size: clamp(30px, 4vw, 44px);
  margin: 6px 0 7px;
}

.settings-sub {
  color: var(--av-muted);
  font-size: 13px;
}

.privacy-banner {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 13px 15px;
  border-radius: 13px;
  border: 1px solid rgba(94, 234, 212, 0.15);
  background: rgba(94, 234, 212, 0.045);
  color: var(--av-muted);
  font-size: 11.5px;
  line-height: 1.7;
}

.privacy-banner svg {
  color: var(--av-success);
  flex-shrink: 0;
  margin-top: 1px;
}

.privacy-banner p + p {
  margin-top: 2px;
}

.section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
}

.section-title {
  font-family: var(--av-font-serif);
  font-size: 23px;
  margin-top: 3px;
}

.section-note {
  font-size: 11px;
  text-align: right;
}

.role-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}









.general-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--av-muted);
  font-size: 12px;
  width: fit-content;
}

.general-link:hover {
  color: var(--av-accent);
}

@media (max-width: 1100px) {
  .role-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .settings-head {
    align-items: flex-start;
    flex-direction: column;
  }

  .section-head {
    align-items: flex-start;
    flex-direction: column;
  }

  .section-note {
    text-align: left;
  }
}
</style>
