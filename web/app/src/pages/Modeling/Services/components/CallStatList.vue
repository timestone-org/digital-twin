<script setup lang="ts">
/**
 * @fileoverview 一个对外服务近一个月按天的调用量。
 *
 * ⚠ 记录里只有行数、耗时与状态码——**没有入参也没有出参**：那是业务数据、
 * 可能含敏感值，而且体积会压垮那张表。要查具体一次调用得靠 `trace_id` 去
 * 结构化日志里找（docs/MODELING_PLATFORM_DESIGN.md D15 的防线 ⑫）。
 */
import type { DtDataColumn, ModelCallStat } from '@dt/contracts'
import { DtDataView } from '@dt/ui'
import { computed } from 'vue'

import { formatDay } from '@/utils/datetime'

const COLUMNS: readonly DtDataColumn[] = [
  { key: 'day', label: '日期', card: 'title' },
  { key: 'total', label: '调用次数', align: 'right', width: '7rem' },
  { key: 'failed', label: '失败次数', align: 'right', width: '7rem' },
]

const EMPTY = {
  title: '近一个月暂无调用记录',
  hint: '服务收到调用请求后，将按日汇总调用次数与失败次数。',
}

const props = defineProps<{ rows: readonly ModelCallStat[] }>()

/**
 * 补一个 `id` 再交给表。
 *
 * ⚠ `DtDataView` 的行必须带 `id`（它按 id 建 key），而按天聚合出来的行没有
 * 主键——那一天本身就是它的唯一标识。
 */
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
