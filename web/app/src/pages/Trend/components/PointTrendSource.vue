<script setup lang="ts">
/**
 * @fileoverview 趋势分析页的「点位历史」源：搜点位、筛点位、勾几个、画一段读数。
 *
 * ⚠ 已勾的点位一直留在清单最前面，不随搜索结果消失：它掉出清单时图上那条线
 * 还在，用户会以为自己已经取消了勾选。
 * ⚠ 清单只列一页，列不下的必须**说出来**：现场一个数据源上百个点位，不说的话
 * 用户会以为看到的就是全部，然后在清单里找一个明明存在的点位怎么也找不到。
 */
import {
  computed,
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
} from 'vue'

import { COLLECT_AGGREGATES } from '@dt/contracts'
import type { DtSelectOption } from '@dt/contracts'
import {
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
import { trendBucketChoices } from '@/features/trend/trendBucket'
import { resolveTrendRange } from '@/features/trend/trendRange'
import type { PointTrendLink } from '@/features/trend/trendLink'
import { usePointTrend } from '../scripts/usePointTrend'

/** 各档折算的说法。⚠ 与 `COLLECT_AGGREGATES` 一一对应，少一条就是下拉里少一项。 */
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

function togglePoint(key: string): void {
  resolving = false
  linked.cancel()
  trend.toggle(key)
}

function selectSource(sourceId: string): void {
  trend.picker.sourceId.value = sourceId
  void trend.picker.search()
}

const aggregateOptions: readonly DtSelectOption[] = COLLECT_AGGREGATES.map(
  (value) => ({ value, label: AGGREGATE_LABELS[value] ?? value }),
)

/**
 * 当前时间范围下选得动的取点间隔。
 * 太细的那几档禁掉而不是藏掉：藏掉会让人以为这个软件就只看得到这么细，而
 * 实际上把时间范围缩小一点就选得上了。
 */
const intervalOptions = computed<DtSelectOption[]>(() => {
  const window = resolveTrendRange(trend.range.value).window
  const span = window === null ? 0 : window.toMs - window.fromMs
  return trendBucketChoices(span).map((one) => ({
    value: one.value,
    label: one.label,
    disabled: one.isTooFine,
  }))
})

/** 清单底下那一句：一共几个、这一页列了几个。 */
const listNote = computed(() => {
  if (trend.picker.error.value !== null) return ''
  const total = trend.picker.total.value
  if (total === 0) return ''
  if (!trend.picker.hasMore.value) return `共 ${total} 个点位。`
  return `共 ${total} 个点位，当前显示前 ${POINT_PICKER_PAGE_SIZE} 个，可通过关键词缩小搜索范围。`
})

/** 图底下那一句：这次按多粗的格子画的，以及空格是怎么补的。 */
const footnote = computed(() => {
  const bucket = trend.bucket.value
  if (bucket === null) return ''
  return (
    `曲线按 ${bucket.label} 聚合显示。` +
    '缺少新读数时沿用前值，超过点位归档心跳间隔后显示为断点。'
  )
})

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
