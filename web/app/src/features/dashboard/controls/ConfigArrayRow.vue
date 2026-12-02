<script setup lang="ts">
/** @fileoverview 可折叠的数组行，移动和删除按钮与展开按钮分别接收焦点。 */
import { DtIcon } from '@dt/ui'
import { computed, ref, useId } from 'vue'

const props = defineProps<{ label: string; defaultOpen: boolean }>()
const expanded = ref<boolean>()
const open = computed(() => expanded.value ?? props.defaultOpen)
const bodyId = useId()
</script>

<template>
  <div class="min-w-0 rounded border border-border-subtle p-2">
    <div class="flex min-w-0 flex-wrap items-center justify-between gap-1">
      <button
        type="button"
        class="dt-array-row__title"
        :aria-expanded="open"
        :aria-controls="bodyId"
        :title="label"
        @click="expanded = !open"
      >
        <DtIcon :name="open ? 'chevron-down' : 'chevron-right'" :size="14" />
        <span class="min-w-0 truncate">{{ label }}</span>
      </button>
      <div class="ml-auto flex flex-wrap items-center gap-1">
        <slot name="actions" />
      </div>
    </div>
    <div v-show="open" :id="bodyId" class="dt-config-grid mt-2">
      <slot />
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-array-row__title {
  display: flex;
  min-width: min(100%, 4rem);
  max-width: 100%;
  min-height: var(--ctl-h-sm);
  flex: 1 1 4rem;
  align-items: center;
  gap: 4px;
  color: var(--text-secondary);
  font-size: var(--font-size-compact);
  cursor: pointer;
}
</style>
