<script setup lang="ts">
/** @fileoverview 权限码标签列表，按上限展示常驻标签并将多余项折叠至展开区域。 */
import { computed } from 'vue'
import { DtTag } from '@dt/ui'

const props = withDefaults(
  defineProps<{
    codes: readonly string[]
    /** 常驻显示的权限码数量。 */
    max?: number
    /** 权限码列表为空时展示的文案。 */
    empty?: string
  }>(),
  { max: 6, empty: '没有任何权限码' },
)

const shown = computed(() => props.codes.slice(0, props.max))
const rest = computed(() => props.codes.slice(props.max))
</script>

<template>
  <div class="code-chips flex min-w-0 flex-wrap items-center gap-1.5">
    <span v-if="codes.length === 0" class="text-xs text-text-disabled">
      {{ empty }}
    </span>
    <DtTag
      v-for="code in shown"
      :key="code"
      class="max-w-full"
      :title="code"
      mono
      ><span class="min-w-0 truncate">{{ code }}</span></DtTag
    >
    <details v-if="rest.length > 0" class="code-chips__more min-w-0">
      <summary class="list-none">
        <DtTag mono :title="rest.join(' ')">+{{ rest.length }}</DtTag>
      </summary>
      <div class="mt-2 flex flex-wrap gap-1.5">
        <DtTag
          v-for="code in rest"
          :key="code"
          class="max-w-full"
          :title="code"
          mono
          ><span class="min-w-0 truncate">{{ code }}</span></DtTag
        >
      </div>
    </details>
  </div>
</template>

<style scoped lang="scss">
.code-chips__more summary::-webkit-details-marker {
  display: none;
}

.code-chips__more summary {
  cursor: pointer;
}
</style>
