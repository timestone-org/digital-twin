<script setup lang="ts">
/** @fileoverview 趋势分析页的点位历史源组件，支持搜索、筛选、勾选点位并展示分桶趋势曲线。 */
import {
  computed,
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
  watch,
} from 'vue'

import { COLLECT_AGGREGATES } from '@dt/contracts'
import type { DtSelectOption } from '@dt/contracts'
import {
  DtEmpty,
  DtHelpTip,
  DtIcon,
  DtInput,
  DtNotice,
  DtSelect,
  DtSwitch,
  DtIconButton,
} from '@dt/ui'

import { useTrendRefresh } from '@/features/trend/useTrendRefresh'
import PageWarning from '@/components/layout/PageWarning.vue'
import TrendSurface from '@/components/trend/TrendSurface.vue'
import { resolveCollectPoint } from '@/api/collectSearch'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import { POINT_PICKER_PAGE_SIZE } from '@/composables/usePointPicker'
import {
  TREND_BUCKET_AUTO,
  trendBucketChoices,
} from '@/features/trend/trendBucket'
import {
  resolveTrendRange,
  type TrendRangeValue,
} from '@/features/trend/trendRange'
import type { PointTrendLink } from '@/features/trend/trendLink'
import { usePointTrend } from '../scripts/usePointTrend'
import PointTrendEmpty from './PointTrendEmpty.vue'

// 聚合方式展示文案
const AGGREGATE_LABELS: Record<string, string> = {
  avg: '平均值',
  max: '最大值',
  min: '最小值',
  sum: '求和',
  count: '样本数',
}

const props = defineProps<{
  initial?: PointTrendLink | undefined
  initialError?: string | undefined
}>()
const trend = usePointTrend()
const linked = useRacedFetch()
let resolving = false
let resumeLink = false
let interruptedSearch = false
onDeactivated(() => {
  resumeLink = resolving
  interruptedSearch = trend.picker.loading.value
  linked.cancel()
})
onActivated(() => {
  if (interruptedSearch) void trend.picker.search()
  interruptedSearch = false
  if (resumeLink && props.initial) void openLinkedPoint(props.initial)
  resumeLink = false
})

/**
 * 解析并加载指定链接指向的点位趋势。
 * @param link 点位趋势深链参数
 */
async function openLinkedPoint(link: PointTrendLink): Promise<void> {
  resolving = true
  trend.range.value = link.range
  trend.interval.value = link.interval
  trend.aggregate.value = link.aggregate
  await linked.run((signal) => resolveCollectPoint(link.identity, signal), {
    ok: (point) => {
      trend.selectPoint(point)
      void trend.query()
    },
    fail: (caught) => {
      trend.failure.value = describeError(caught)
    },
    settled: () => {
      resolving = false
    },
  })
}

/**
 * 切换指定点位的勾选状态并取消待决的链接解析。
 * @param key 点位键
 */
function togglePoint(key: string): void {
  resolving = false
  linked.cancel()
  trend.toggle(key)
}

/**
 * 切换数据源筛选条件并重新搜索点位。
 * @param sourceId 数据源 ID
 */
function selectSource(sourceId: string): void {
  trend.picker.sourceId.value = sourceId
  void trend.picker.search()
}

const aggregateOptions: readonly DtSelectOption[] = COLLECT_AGGREGATES.map(
  (value) => ({ value, label: AGGREGATE_LABELS[value] ?? value }),
)

/** 当前时间范围下可选的聚合间隔选项。 */
const intervalOptions = computed<DtSelectOption[]>(() => {
  const window = resolveTrendRange(trend.range.value).window
  const span = window === null ? 0 : window.toMs - window.fromMs
  return trendBucketChoices(span).map((one) => ({
    value: one.value,
    label: one.label,
    disabled: one.isTooFine,
  }))
})

watch(
  [intervalOptions, trend.interval],
  ([options, current]) => {
    if (options.find((one) => one.value === current)?.disabled === true) {
      trend.interval.value = TREND_BUCKET_AUTO
    }
  },
  { flush: 'sync' },
)

/** 点位清单底部的数量说明文案。 */
const listNote = computed(() => {
  if (trend.picker.error.value !== null) return ''
  const total = trend.picker.total.value
  if (total === 0) return ''
  if (!trend.picker.hasMore.value) return `共 ${total} 个点位。`
  return `共 ${total} 个点位，当前显示前 ${POINT_PICKER_PAGE_SIZE} 个，可通过关键词缩小搜索范围。`
})

/** 曲线底部的聚合与断点说明文案。 */
const footnote = computed(() => {
  const bucket = trend.bucket.value
  if (bucket === null || trend.pointCount.value === 0) return ''
  return (
    `曲线按 ${bucket.label} 聚合显示。` +
    '缺少新读数时沿用前值，超过点位归档心跳间隔后显示为断点。'
  )
})

const isPendingQuery = computed(
  () =>
    !trend.hasQueried.value &&
    !trend.loading.value &&
    !trend.failure.value &&
    trend.selected.value.length > 0,
)

const isEmptyResult = computed(
  () =>
    trend.hasQueried.value &&
    !trend.loading.value &&
    !trend.dirty.value &&
    !trend.failure.value &&
    trend.selected.value.length > 0 &&
    trend.pointCount.value === 0,
)

/**
 * 更新时间范围并立即触发一次点位趋势查询。
 * @param range 新的时间范围
 */
function changeRange(range: TrendRangeValue): void {
  trend.range.value = range
  void trend.query()
}

onMounted(() => {
  void trend.picker.loadSources()
  void trend.picker.search()
  trend.failure.value = props.initialError ?? null
  if (props.initial) void openLinkedPoint(props.initial)
})

const completedAt = useTrendRefresh(trend, () => [
  trend.range.value,
  trend.interval.value,
  trend.aggregate.value,
])
onUnmounted(() => {
  linked.cancel()
  trend.dispose()
})
</script>

<template>
  <TrendSurface
    :items="trend.items.value"
    :selected="trend.selected.value"
    :series="trend.series.value"
    :loading="trend.loading.value"
    :dirty="trend.dirty.value"
    :truncation="trend.truncation.value"
    :failure="trend.failure.value"
    :range="trend.range.value"
    :caption="{ footnote, completedAt }"
    blank-hint="可更换关键词，或关闭筛选查看已停止归档点位的留存数据。"
    @toggle="togglePoint"
    @clear="trend.clear()"
    @query="trend.query()"
    @update:range="trend.range.value = $event"
  >
    <template v-if="isEmptyResult || isPendingQuery" #empty>
      <PointTrendEmpty
        v-if="isEmptyResult"
        :node-keys="trend.selected.value"
        :preset="trend.range.value.preset"
        @query="changeRange"
      />
      <DtEmpty
        v-else
        class="min-h-0 flex-1"
        icon="chart-line"
        title="点击「查询」查看趋势曲线"
        hint="已选择点位，点击上方「查询」加载所选时段的历史数据。"
      />
    </template>
    <template #options>
      <div class="w-36">
        <DtSelect
          :model-value="trend.interval.value"
          :options="intervalOptions"
          label="聚合间隔"
          size="sm"
          @update:model-value="trend.interval.value = $event"
        >
          <template #label-extra
            ><DtHelpTip
              label="聚合间隔说明"
              text="每个数据点对应的时间段。间隔越短，曲线保留的细节越多。可选间隔取决于查询时间范围。"
          /></template>
        </DtSelect>
      </div>
      <div class="w-28">
        <DtSelect
          :model-value="trend.aggregate.value"
          :options="aggregateOptions"
          label="聚合方式"
          size="sm"
          @update:model-value="trend.aggregate.value = $event"
        >
          <template #label-extra
            ><DtHelpTip
              label="聚合方式说明"
              text="将同一时间段内的多条读数汇总为一个值。例如选择平均值时，每个点表示该时段的平均读数。"
          /></template>
        </DtSelect>
      </div>
    </template>

    <template #filters>
      <DtSelect
        v-if="trend.picker.sourceOptions.value.length > 1"
        :model-value="trend.picker.sourceId.value"
        :options="trend.picker.sourceOptions.value"
        label="数据源筛选"
        size="sm"
        data-test="trend-source-filter"
        @update:model-value="selectSource"
      />

      <div
        class="flex flex-nowrap items-end gap-1.5"
        data-test="trend-point-search-group"
      >
        <DtInput
          v-model="trend.picker.keyword.value"
          class="min-w-0 flex-1"
          size="sm"
          label="点位搜索"
          placeholder="输入点位名称或编码后按回车键"
          @enter="trend.picker.search()"
        >
          <template #leading><DtIcon name="search" :size="14" /></template>
        </DtInput>
        <DtIconButton
          variant="outline"
          intent="neutral"
          size="sm"
          :loading="trend.picker.loading.value"
          icon="search"
          label="搜索"
          @click="trend.picker.search()"
        />
      </div>

      <DtSwitch
        :model-value="trend.drawableOnly.value"
        size="sm"
        label="仅显示已启用归档的点位"
        @update:model-value="trend.drawableOnly.value = $event"
      />

      <DtNotice
        v-if="trend.picker.error.value"
        intent="danger"
        icon="alert-circle"
      >
        {{ trend.picker.error.value }}
      </DtNotice>
      <PageWarning
        v-if="trend.picker.sourceError.value"
        title="数据源名称暂不可用"
        message="名称相同的点位暂用短码区分。"
      />
      <p v-if="listNote" class="text-xs text-text-disabled">
        {{ listNote }}
      </p>
    </template>
  </TrendSurface>
</template>
