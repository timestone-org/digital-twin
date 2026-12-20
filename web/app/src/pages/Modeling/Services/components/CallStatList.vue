<script setup lang="ts">
/** @fileoverview 展示模型服务近一个月按天汇总的调用量与失败次数。 */
import type { DtDataColumn, ModelCallStat } from '@dt/contracts'
import { DtDataView } from '@dt/ui'
import { computed } from 'vue'

import { formatDay } from '@/utils/datetime'

// 调用统计表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'day', label: '日期', card: 'title' },
  { key: 'total', label: '调用次数', align: 'right', width: '7rem' },
  { key: 'failed', label: '失败次数', align: 'right', width: '7rem' },
]

// 空列表提示文案
const EMPTY = {
  title: '近一个月暂无调用记录',
  hint: '服务收到调用请求后，将按日汇总调用次数与失败次数。',
}

const props = defineProps<{ rows: readonly ModelCallStat[] }>()

const listed = computed(() =>
  props.rows.map((row) => ({ ...row, id: row.day })),
)
</script>

<template>
  <DtDataView
    view="table"
    :columns="COLUMNS"
    :rows="listed"
    :empty="EMPTY"
    :layout="{ fixedLayout: true, minWidth: '24rem' }"
  >
    <template #cell-day="{ row }">{{ formatDay(row.day) }}</template>
    <template #cell-total="{ row }">{{ row.total }}</template>
    <template #cell-failed="{ row }">{{ row.failed }}</template>
  </DtDataView>
</template>
