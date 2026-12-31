<script setup lang="ts">
/** @fileoverview 原始采样数据表格，支持按列展示指标与追加加载更多。 */
import { DtButton, DtDataView, DtSpinner } from '@dt/ui'

import type { SampleColumn, SampleRow } from '../scripts/sampleTable'

defineProps<{
  columns: readonly SampleColumn[]
  rows: readonly SampleRow[]
  loading: boolean
  loadingMore: boolean
  hasMore: boolean
  error: string | null
}>()

const emit = defineEmits<{ more: []; retry: [] }>()
</script>

<template>
  <DtDataView
    class="min-h-0 flex-1"
    view="table"
    :columns="columns"
    :rows="rows"
    :loading="loading"
    :error="error"
    :layout="{
      toggle: false,
      fixedLayout: true,
      minWidth: `${columns.length * 9 + 3}rem`,
    }"
    :empty="{
      title: '所选时段暂无数据',
      hint: '请调整查询时段。外部数据记录始于 2023-01-01。',
    }"
    @retry="emit('retry')"
  >
    <template #summary>
      <template v-if="loading && rows.length === 0">
        正在从现场能源管理系统读取数据…
      </template>
      <template v-else>
        已加载 {{ rows.length }} 行{{ hasMore ? '，还有更多' : '' }}
      </template>
    </template>

    <template
      v-for="column in columns"
      :key="column.key"
      #[column.slot]="{ row }"
    >
      {{ row.cells[column.key] }}
    </template>
  </DtDataView>

  <div v-if="hasMore" class="flex justify-center">
    <DtButton
      size="sm"
      variant="ghost"
      :disabled="loadingMore"
      @click="emit('more')"
    >
      <DtSpinner v-if="loadingMore" :size="14" label="正在加载" />
      <span v-else>加载更多</span>
    </DtButton>
  </div>
</template>
