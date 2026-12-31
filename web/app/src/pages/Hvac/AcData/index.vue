<script setup lang="ts">
/** @fileoverview 空调原始数据详情页，按所选数据集与时间区间提供表格和折线两种查看方式。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import type { AcDataset, AcUnit, DtSelectOption } from '@dt/contracts'
import { DtNotice, DtPageState } from '@dt/ui'

import * as hvac from '@/api/hvac'
import { AppShell } from '@/components/layout'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  RANGE_PRESETS,
  defaultMetrics,
  recentRange,
  rangeProblem,
  toggleMetric,
} from './scripts/acDataQuery'
import { describeAcDataError } from './scripts/acDataError'
import { toSampleColumns, toSampleRow } from './scripts/sampleTable'
import { useAcDataView } from './scripts/useAcDataView'
import { useCursorList } from '@/composables/useCursorList'
import { useRawSeries } from './scripts/useRawSeries'
import AcDataToolbar from './components/AcDataToolbar.vue'
import RawSampleTable from './components/RawSampleTable.vue'
import RawSeriesChart from './components/RawSeriesChart.vue'

const route = useRoute()
const acUnitId = computed(() => String(route.params.acUnitId ?? ''))

const view = useAcDataView()
const catalog = useRacedFetch()
const unitLoader = useRacedFetch()
const unit = ref<AcUnit | null>(null)
const datasets = ref<AcDataset[]>([])
const datasetKey = ref('')
const catalogError = ref<string | null>(null)
const selected = ref<string[]>([])

const pageTitle = computed(() =>
  unit.value === null
    ? '空调原始数据'
    : `${unit.value.serial} · ${unit.value.name} 原始数据`,
)

const pageSubtitle = computed(() => {
  const parts: string[] = []
  if (unit.value !== null) {
    parts.push(`${unit.value.workshop.name} · ${unit.value.room.name}`)
  }
  if (dataset.value?.description) {
    parts.push(dataset.value.description)
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
})

const opening = recentRange(RANGE_PRESETS[1]?.hours ?? 6)
const from = ref(opening.from)
const to = ref(opening.to)

const dataset = computed(() =>
  datasets.value.find((item) => item.key === datasetKey.value),
)
const metrics = computed(() => dataset.value?.metrics ?? [])
const datasetOptions = computed<DtSelectOption[]>(() =>
  datasets.value.map((item) => ({ value: item.key, label: item.name })),
)
const columns = computed(() => toSampleColumns(metrics.value))

const samples = useCursorList(
  (after) =>
    hvac.listRawSamples(acUnitId.value, {
      from: from.value,
      to: to.value,
      ...(after === null ? {} : { after }),
    }),
  describeAcDataError,
)
const series = useRawSeries(() =>
  hvac.getRawSeries(acUnitId.value, {
    from: from.value,
    to: to.value,
    metrics: selected.value,
  }),
)

const rows = computed(() =>
  samples.items.value.map((item) => toSampleRow(item, metrics.value)),
)
const problem = computed(() =>
  view.value === 'table' ? samples.problem.value : series.problem.value,
)
const localRangeError = computed(() =>
  rangeProblem({ from: from.value, to: to.value }),
)
const rangeError = computed(() =>
  problem.value?.kind === 'range'
    ? problem.value.message
    : localRangeError.value,
)
const otherError = computed(() =>
  problem.value?.kind === 'other' ? problem.value.message : null,
)
const isSamplesStale = ref(false)
const isBlocked = computed(
  () =>
    problem.value?.kind === 'unbound' || problem.value?.kind === 'unavailable',
)

/** 按当前视图刷新原始数据。 */
function reloadAll(): void {
  if (localRangeError.value !== null || datasetKey.value === '') return
  if (view.value === 'table') {
    isSamplesStale.value = false
    void samples.reload()
    return
  }
  isSamplesStale.value = true
  if (selected.value.length > 0) void series.load(metrics.value)
}

/** 加载当前空调台账信息以在顶栏与页签显示具体空调标识。 */
async function loadUnit(): Promise<void> {
  const id = acUnitId.value
  if (id === '') {
    unit.value = null
    return
  }
  await unitLoader.run((signal) => hvac.getAcUnit(id, signal), {
    ok: (found) => (unit.value = found),
    fail: () => (unit.value = null),
    settled: () => undefined,
  })
}

/** 加载可选数据集目录并初始化默认选项。 */
async function loadCatalog(): Promise<void> {
  await catalog.run(() => hvac.listAcDatasets(), {
    ok: (found) => {
      datasets.value = found
      datasetKey.value = found[0]?.key ?? ''
      selected.value = defaultMetrics(found[0]?.metrics ?? [])
      catalogError.value = null
    },
    fail: (caught) => (catalogError.value = describeError(caught)),
    settled: () => undefined,
  })
}

/**
 * 将时间区间设为最近指定小时数。
 * @param hours 回看小时数
 */
function applyPreset(hours: number): void {
  const next = recentRange(hours)
  from.value = next.from
  to.value = next.to
}

/**
 * 切换单个指标的勾选状态并刷新曲线。
 * @param metric 目标指标键
 */
function onToggle(metric: string): void {
  selected.value = toggleMetric(selected.value, metric)
  if (selected.value.length > 0) void series.load(metrics.value)
}

/** 加载下一页原始采样记录。 */
function onMore(): void {
  void samples.loadMore()
}

watch(acUnitId, () => void loadUnit())
watch(datasetKey, () => {
  selected.value = defaultMetrics(metrics.value)
})
watch([acUnitId, from, to, datasetKey], () => reloadAll())
watch(view, (next) => {
  if (next === 'chart' && selected.value.length > 0) {
    void series.load(metrics.value)
  }
  if (next === 'table' && isSamplesStale.value) reloadAll()
})

onMounted(() => {
  void loadUnit()
  void loadCatalog()
})

onBeforeUnmount(() => {
  catalog.cancel()
  unitLoader.cancel()
})
</script>

<template>
  <AppShell
    :title="pageTitle"
    :subtitle="pageSubtitle"
    back-to="/hvac/units"
    back-label="返回台账"
  >
    <div class="flex h-full min-h-0 flex-col gap-4">
      <AcDataToolbar
        :dataset-options="datasetOptions"
        :dataset-key="datasetKey"
        :from="from"
        :to="to"
        :view="view"
        :presets="RANGE_PRESETS"
        :range-error="rangeError"
        @update:dataset-key="datasetKey = $event"
        @update:from="from = $event"
        @update:to="to = $event"
        @update:view="view = $event"
        @preset="applyPreset"
      />

      <DtNotice v-if="catalogError" intent="danger">{{
        catalogError
      }}</DtNotice>

      <DtPageState
        v-if="isBlocked"
        :empty="problem?.kind === 'unbound'"
        :error="problem?.kind === 'unavailable' ? problem.message : null"
        empty-title="尚未绑定数据源"
        :empty-hint="problem?.message"
        @retry="reloadAll"
      />

      <RawSampleTable
        v-else-if="view === 'table'"
        :columns="columns"
        :rows="rows"
        :loading="samples.loading.value"
        :loading-more="samples.loadingMore.value"
        :has-more="samples.hasMore.value"
        :error="otherError"
        @more="onMore"
        @retry="reloadAll"
      />

      <RawSeriesChart
        v-else
        :metrics="metrics"
        :selected="selected"
        :series="series.series.value"
        :interval-minutes="series.intervalMinutes.value"
        :loading="series.loading.value"
        :error="otherError"
        @toggle="onToggle"
        @retry="reloadAll"
      />
    </div>
  </AppShell>
</template>
