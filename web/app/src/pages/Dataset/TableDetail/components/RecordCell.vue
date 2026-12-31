<script setup lang="ts">
/** @fileoverview 渲染台账数据单元格，展示计算状态、值、样本提示及人工修正角标与撤销入口。 */
import { computed } from 'vue'
import type { DatasetColumn } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtIcon, DtTooltip } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import {
  cellValue,
  computeErrorOf,
  formatCell,
  overrideBadge,
  overrideOf,
  sampleLevel,
  sampleTip,
  type RecordRow,
} from '../scripts/recordView'

const props = defineProps<{
  column: DatasetColumn
  row: RecordRow
  /** 当前列在当前页的样本数中位数。 */
  median: number | null
  /** 是否禁用单元格内的撤销操作。 */
  busy: boolean
}>()

const emit = defineEmits<{ revoke: [column: DatasetColumn, row: RecordRow] }>()

const failure = computed(() =>
  computeErrorOf(props.row.record, props.column.key),
)

const text = computed(() =>
  formatCell(cellValue(props.column, props.row.record), props.column),
)

const sample = computed(() => {
  const count = props.row.record.samples?.[props.column.key]
  const level = sampleLevel(count, {
    agg: props.column.agg,
    median: props.median,
  })
  return { level, tip: sampleTip(count, level) }
})

const badge = computed(() => {
  const entry = overrideOf(props.row.record, props.column.key)
  return entry === null ? null : overrideBadge(entry)
})
</script>

<template>
  <span
    class="record-cell inline-flex min-w-0 items-center gap-1"
    :data-column="props.column.key"
  >
    <DtTooltip v-if="failure !== null" :content="failure" side="bottom">
      <span class="inline-flex items-center gap-1 text-state-danger">
        <DtIcon name="alert-circle" :size="12" />
        计算失败
      </span>
    </DtTooltip>

    <DtTooltip
      v-else-if="sample.tip !== ''"
      :content="sample.tip"
      side="bottom"
    >
      <span
        class="truncate text-text-disabled underline decoration-dotted underline-offset-4"
        :data-sample="sample.level"
      >
        {{ text }}
      </span>
    </DtTooltip>

    <span v-else class="truncate">{{ text }}</span>

    <DtTooltip v-if="badge" :content="badge.tip" side="bottom">
      <PermGuard :codes="[PERMISSION_CODES.datasetOverride]">
        <DtButton
          variant="ghost"
          intent="neutral"
          size="xs"
          :icon="badge.icon"
          :class="badge.toneClass"
          :disabled="props.busy"
          :aria-label="`撤销${badge.label}：${props.column.name}`"
          :data-override="badge.icon === 'database' ? 'migration' : 'human'"
          @click="emit('revoke', props.column, props.row)"
        />
        <template #fallback>
          <span
            class="inline-flex p-0.5"
            :class="badge.toneClass"
            :title="badge.label"
            :data-override="badge.icon === 'database' ? 'migration' : 'human'"
          >
            <DtIcon :name="badge.icon" :size="12" />
          </span>
        </template>
      </PermGuard>
    </DtTooltip>
  </span>
</template>

<style scoped lang="scss">
td.is-right .record-cell {
  flex-direction: row-reverse;
}
</style>
