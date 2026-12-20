<script setup lang="ts">
/** @fileoverview 紧凑视口主导航抽屉，提供导航菜单入口与弹层管理。 */
import { onDeactivated, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { DtButton, DtIconButton, DtModal } from '@dt/ui'
import AppNavRail from './AppNavRail.vue'

const isOpen = ref(false)
const route = useRoute()

/** 关闭主导航抽屉。 */
function close(): void {
  isOpen.value = false
}

watch(() => route.path, close)
onDeactivated(close)

/**
 * 点击导航链接后关闭抽屉。
 * @param event 点击事件
 */
function onNavigate(event: MouseEvent): void {
  if (event.target instanceof Element && event.target.closest('a[href]')) {
    close()
  }
}
</script>

<template>
  <span class="inline-flex shrink-0">
    <DtIconButton
      variant="soft"
      intent="primary"
      size="sm"
      icon="layout-grid"
      label="打开主导航"
      tooltip="主导航"
      :aria-expanded="isOpen"
      aria-haspopup="dialog"
      @click="isOpen = true"
    />
  </span>
  <DtModal v-model="isOpen" title="主导航" variant="drawer" width="auto">
    <template #header="{ close: closeDrawer }">
      <DtButton
        class="absolute right-3 top-4 z-50"
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="close"
        aria-label="关闭"
        @click="closeDrawer"
      />
    </template>
    <AppNavRail menu @click="onNavigate" />
  </DtModal>
</template>
