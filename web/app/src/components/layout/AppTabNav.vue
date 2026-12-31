<script setup lang="ts">
/** @fileoverview 页内分区的链接页签导航组件。 */
import { RouterLink, useRoute } from 'vue-router'

import { DtIcon } from '@dt/ui'

/** 页内分区页签项。 */
export interface AppTabItem {
  key: string
  label: string
  icon: string
  to: string
}

defineProps<{
  items: readonly AppTabItem[]
  /** 供辅助技术识别页签导航区的名称。 */
  label: string
}>()

const route = useRoute()
</script>

<template>
  <nav
    v-if="items.length > 0"
    class="flex flex-wrap items-center gap-1 border-b border-border-subtle pb-2"
    :aria-label="label"
  >
    <RouterLink
      v-for="item in items"
      :key="item.key"
      :to="item.to"
      class="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors"
      :class="
        route.path === item.to
          ? 'bg-accent-primary/10 text-accent-on-surface'
          : 'text-text-secondary hover:bg-accent-primary/10 hover:text-text-primary'
      "
      :aria-current="route.path === item.to ? 'page' : undefined"
    >
      <DtIcon :name="item.icon" :size="14" />
      {{ item.label }}
    </RouterLink>
  </nav>
</template>
