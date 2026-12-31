<script setup lang="ts">
/** @fileoverview 台账详情的趋势分区，展示台账趋势图并提供跳转趋势分析页的入口。 */
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import type { DatasetColumn, DatasetTable } from '@dt/contracts'
import { DtIcon } from '@dt/ui'

import DatasetTrendChart from '@/components/trend/DatasetTrendChart.vue'
import { datasetTrendTo } from '@/features/trend/trendLink'

const props = defineProps<{
  table: DatasetTable | null
  columns: readonly DatasetColumn[]
  /** 是否存在正在进行的列操作。 */
  busy: boolean
}>()

const tableId = computed(() => props.table?.id ?? '')
</script>

<template>
  <div class="flex min-h-0 flex-col gap-3">
    <div class="flex flex-wrap items-center justify-end gap-2">
      <RouterLink
        v-if="tableId !== ''"
        :to="datasetTrendTo(tableId)"
        class="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-text-secondary transition-colors hover:bg-accent-primary/10 hover:text-text-primary"
      >
        <DtIcon name="chart-line" :size="14" />
        在趋势分析页打开（可与点位历史对照）
      </RouterLink>
    </div>

    <DatasetTrendChart
      v-if="tableId !== ''"
      :key="tableId"
      :table-id="tableId"
      :columns="props.columns"
      :busy="props.busy"
    />
  </div>
</template>
