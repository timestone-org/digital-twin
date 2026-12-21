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
  /** 批次统计信息是否正在加载中。 */
  loading?: boolean
}>()

const emit = defineEmits<{ select: [value: string] }>()

const SKELETON_ROWS = [1, 2, 3, 4] as const // 加载骨架占位行数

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

    <div
      v-if="props.loading && rows.length === 0"
      class="flex flex-1 flex-col gap-2 py-2"
      role="status"
      aria-live="polite"
    >
      <span class="text-xs text-text-disabled">正在统计运行组合覆盖…</span>
      <div
        v-for="row in SKELETON_ROWS"
        :key="row"
        class="h-8 animate-pulse rounded-md bg-surface-raised"
      />
    </div>

    <DtEmpty
      v-else-if="rows.length === 0"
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
