<script setup lang="ts">
/** @fileoverview 检查器通用可折叠分组外壳。 */
import { DtDisclosure } from '@dt/ui'
import { computed } from 'vue'

import { isSectionOpen, setSectionOpen } from '../../scripts/sectionCollapse'

const props = defineProps<{
  title: string
  /** 初始是否折叠。 */
  collapsed?: boolean
}>()

const open = computed(() =>
  isSectionOpen(props.title, props.collapsed !== true),
)
</script>

<template>
  <DtDisclosure
    class="inspector-section"
    :title="title"
    :open="open"
    unmount-on-close
    @update:open="setSectionOpen(title, $event)"
  >
    <slot />
  </DtDisclosure>
</template>

<style scoped lang="scss">
.inspector-section {
  :deep(.dt-disclosure__summary) {
    padding-block: 0.65rem;
    color: var(--text-primary);
    font-weight: 600;
  }
  :deep(.dt-disclosure__body) {
    gap: 0.75rem;
    padding-bottom: 0.875rem;
    overflow-wrap: anywhere;
    > * {
      min-width: 0;
    }
  }
}
</style>
