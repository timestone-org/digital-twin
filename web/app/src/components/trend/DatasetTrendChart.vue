<script setup lang="ts">
/** @fileoverview 展示单张台账的趋势曲线，支持选择数值列与时间范围查询，并透传外部筛选插槽。 */
import { computed, onMounted, onUnmounted } from 'vue'

import type { DatasetColumn } from '@dt/contracts'

import { useDatasetTrend } from '@/features/trend/useDatasetTrend'
import DatasetTrendEmpty from './DatasetTrendEmpty.vue'
import type { TrendRangeValue } from '@/features/trend/trendRange'
import { useTrendRefresh } from '@/features/trend/useTrendRefresh'
import TrendSurface from './TrendSurface.vue'

const props = withDefaults(
  defineProps<{
    tableId: string
    columns: readonly DatasetColumn[]
    /** 是否存在外部写操作正在进行。 */
    busy?: boolean | undefined
  }>(),
  { busy: false },
)

const trend = useDatasetTrend(
  () => props.tableId,
  () => props.columns,
)

onMounted(() => {
  void trend.query()
})

onUnmounted(trend.dispose)

const completedAt = useTrendRefresh(trend, () => trend.range.value)
const empty = computed(
  () =>
    trend.hasQueried.value &&
    !trend.loading.value &&
    !props.busy &&
    !trend.dirty.value &&
    !trend.failure.value &&
    trend.pointCount.value === 0,
)
/**
 * 更新时间范围并触发查询。
 * @param range 新的时间范围
 */
function changeRange(range: TrendRangeValue): void {
  trend.range.value = range
  void trend.query()
}

const footnote = computed(() =>
  trend.pointCount.value > 0 ? `共 ${trend.pointCount.value} 个数据点。` : '',
)
</script>

<template>
  <TrendSurface
    :items="trend.items.value"
    :selected="trend.selected.value"
    :series="trend.series.value"
    :loading="trend.loading.value || props.busy"
    :dirty="trend.dirty.value"
    :truncation="trend.truncation.value"
    :failure="trend.failure.value"
    :range="trend.range.value"
    blank-hint="趋势图仅支持数值列。请在「列配置」中添加数值列。"
    :caption="{ footnote, completedAt }"
    @toggle="trend.toggle($event)"
    @clear="trend.clear()"
    @query="trend.query()"
    @update:range="trend.range.value = $event"
  >
    <template v-if="empty" #empty>
      <DatasetTrendEmpty
        :table-id="tableId"
        :preset="trend.range.value.preset"
        @query="changeRange"
      />
    </template>
    <template #filters><slot name="filters" /></template>
  </TrendSurface>
</template>
