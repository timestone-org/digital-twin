<script setup lang="ts">
/** @fileoverview 台账详情的列配置分区，展示配置提示与数据列列表。 */
import { computed } from 'vue'
import type { DatasetColumn, DatasetTable } from '@dt/contracts'
import { DtNotice } from '@dt/ui'
import PageWarning from '@/components/layout/PageWarning.vue'

import ColumnList from './ColumnList.vue'
import { formatInterval } from '../../scripts/collectSummary'

const props = defineProps<{
  table: DatasetTable | null
  columns: readonly DatasetColumn[]
  busy: boolean
}>()

const emit = defineEmits<{
  edit: [column: DatasetColumn]
  remove: [column: DatasetColumn]
  move: [column: DatasetColumn, delta: -1 | 1]
}>()

const hasPointColumn = computed(() =>
  props.columns.some((one) => one.source === 'point'),
)

const mismatch = computed(() => {
  const table = props.table
  if (table === null || !hasPointColumn.value) return null
  if (table.collect_mode !== 'manual') return null
  return '当前台账采用人工录入，点位汇总列不会自动更新。请将列来源改为人工录入，或将台账取数方式改为自动采集。'
})

const period = computed(() => {
  const table = props.table
  if (table === null || table.collect_mode !== 'aggregate') return null
  return `点位列每 ${formatInterval(table.collect_interval_ms)}从点位历史汇总出一个数。`
})
</script>

<template>
  <div class="flex min-h-0 flex-col gap-3">
    <PageWarning
      v-if="mismatch"
      title="点位列不会自动取数"
      :message="mismatch"
    />
    <DtNotice v-else-if="period && hasPointColumn" intent="info">
      {{ period }}
    </DtNotice>

    <ColumnList
      :columns="props.columns"
      :busy="props.busy"
      @edit="emit('edit', $event)"
      @remove="emit('remove', $event)"
      @move="(column, delta) => emit('move', column, delta)"
    />
  </div>
</template>
