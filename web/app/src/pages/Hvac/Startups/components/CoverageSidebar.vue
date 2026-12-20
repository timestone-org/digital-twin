<script setup lang="ts">
/** @fileoverview 展示各运行组合的可用事件覆盖度，并支持按组合筛选事件。 */
import { computed } from 'vue'
import type { CombinationCoverage } from '@dt/contracts'
import { DtCard, DtEmpty, DtProgress, DtTag } from '@dt/ui'

import { THIN_THRESHOLD, coverageRows } from '../scripts/startupView'

const props = defineProps<{
  items: readonly CombinationCoverage[]
  /** 当前选中的运行组合标识，空串表示全部组合。 */
  selected: string
}>()

const emit = defineEmits<{ select: [value: string] }>()

const rows = computed(() => coverageRows(props.items))

/**
 * 切换选中的运行组合，再次点击已选组合时清除筛选。
 * @param value 运行组合标识
 */
function toggle(value: string): void {
  emit('select', props.selected === value ? '' : value)
}
</script>

<template>
  <DtCard
    padding="sm"
    class="flex min-h-0 flex-1 flex-col gap-2"
    role="complementary"
    aria-label="组合覆盖"
  >
    <div class="flex shrink-0 items-baseline justify-between gap-2">
      <span class="text-xs tracking-widest text-text-secondary">组合覆盖</span>
      <span class="text-2xs text-text-disabled">点一条筛事件</span>
    </div>

    <DtEmpty
      v-if="rows.length === 0"
      title="暂无可用事件"
      hint="抽取完成后，将按运行组合统计可用事件数。"
    />

    <ul
      v-else
      class="m-0 min-h-0 flex-1 list-none space-y-0.5 overflow-y-auto p-0"
    >
      <li v-for="row in rows" :key="row.value">
        <button
          type="button"
          class="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 rounded-md px-2 py-1.5 text-left"
          :class="
            row.value === props.selected
              ? 'bg-accent-primary/10 text-accent-primary'
              : 'text-text-primary hover:bg-surface-raised'
          "
          :aria-current="row.value === props.selected ? 'true' : undefined"
          :title="row.label"
          @click="toggle(row.value)"
        >
          <span class="truncate text-xs">{{ row.label }}</span>
          <DtTag size="sm" :intent="row.isThin ? 'warning' : 'neutral'">
            {{ row.count }} 条
          </DtTag>
          <DtProgress
            class="col-span-2"
            size="sm"
            :value="row.count"
            :max="row.max"
            :intent="row.isThin ? 'warning' : 'primary'"
          />
        </button>
      </li>
    </ul>

    <p v-if="rows.length > 0" class="shrink-0 text-2xs text-text-disabled">
      少于 {{ THIN_THRESHOLD }} 条的已标黄：样本太少，先别拿它训练。
    </p>
  </DtCard>
</template>
