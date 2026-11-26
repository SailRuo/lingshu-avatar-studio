<script setup lang="ts">
import { computed } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import AppShell from './components/layout/AppShell.vue'
import ToastHost from './components/ui/ToastHost.vue'

const route = useRoute()
const bare = computed(() => route.name === 'demo-record')
</script>

<template>
  <AppShell v-if="!bare">
    <RouterView />
  </AppShell>
  <RouterView v-else />
  <ToastHost />
</template>
