<script setup lang="ts">
/** @fileoverview 模型和信息牌的属性分组切换。 */
import type { DtSegmentedOption } from '@dt/contracts'
import { DtSegmented } from '@dt/ui'

defineProps<{ label: string; options: readonly DtSegmentedOption[] }>()
const tab = defineModel<string>({ required: true })
</script>

<template>
  <div class="inspector-tabs">
    <DtSegmented
      v-model="tab"
      :options="options"
      :aria-label="label"
      size="sm"
      block
    />
  </div>
</template>

<style scoped lang="scss">
.inspector-tabs {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky);
  padding: 0.375rem 0.75rem 0.625rem;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-panel);
}
</style>
