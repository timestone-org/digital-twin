<script setup lang="ts">
/**
 * @fileoverview 共享「历史 / 线上预测对比」视图：挂在预测工作台「模型评估」
 * 与模型详情「评估」页签下方。汇总全部 / 真实记录 / 历史补全误差（含 0 分钟
 * 与等待事件拆分），支持按来源、版本、运行组合与时间范围筛选、双图分析、
 * 游标分页逐条核对，以及受权限控制的历史预测补全入口。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type {
  DtDataColumn,
  ShutdownPredictionSummary,
  StartupPredictionSource,
  StartupPredictionSummary,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtCheckbox,
  DtDataView,
  DtDateTimeInput,
  DtHelpTip,
  DtNotice,
  DtPagination,
  DtProgress,
  DtSelect,
  DtSpinner,
  DtTag,
  useConfirm,
} from '@dt/ui'

import * as hvac from '@/api/hvac'
import PermGuard from '@/components/PermGuard.vue'
import { describeError } from '@/composables/useAsyncList'
import { useCursorPages } from '@/composables/useCursorPages'
import { useRacedFetch } from '@/composables/useRacedFetch'
import StartupPredictionCharts from './StartupPredictionCharts.vue'
import StartupPredictionSummaryCards from './StartupPredictionSummaryCards.vue'
import {
  backfillProgress,
  predictionSourceOptions,
  runningSetFilterOptions,
  toComparisonRows,
  versionFilterOptions,
  type AnyPredictionEpisode,
} from './startupPredictionComparison'
import {
  usePredictionBackfill,
  type PredictionKind,
} from './usePredictionBackfill'

const DETAIL_COLUMNS: readonly DtDataColumn[] = [
  { key: 'started', label: '起始时刻', width: '19%', card: 'title' },
  { key: 'combination', label: '运行组合', width: '16%', card: 'meta' },
  { key: 'actual', label: '实际时长', width: '11%', align: 'right' },
  { key: 'predicted', label: '预测时长', width: '11%', align: 'right' },
  { key: 'error', label: '偏差', width: '11%', align: 'right' },
  { key: 'source', label: '来源', width: '12%' },
  { key: 'version', label: '模型版本' },
]

const PAGE_SIZE_DEFAULT = 20

const props = withDefaults(
  defineProps<{
    kind?: PredictionKind
    roomId: string
    /** 可选：来自当前房间配置的服务组合列表，补充筛选选项。 */
    servingSets?: readonly (readonly string[])[] | undefined
  }>(),
  { kind: 'startup' },
)

const isShutdown = computed(() => props.kind === 'shutdown')
const actionLabel = computed(() => (isShutdown.value ? '关机' : '开机'))

const confirm = useConfirm()
const summaryFetch = useRacedFetch()
const summary = ref<
  StartupPredictionSummary | ShutdownPredictionSummary | null
>(null)
const summaryLoading = ref(false)
const summaryError = ref<string | null>(null)

const sourceFilter = ref<'' | StartupPredictionSource>('')
const versionFilter = ref('')
const setFilter = ref('')
const startedFrom = ref('')
const startedTo = ref('')
const pageSize = ref(PAGE_SIZE_DEFAULT)
const shouldRecomputeBackfilled = ref(false)

const backfill = usePredictionBackfill(() => props.roomId, {
  kind: () => props.kind,
  onCompleted: () => {
    void loadSummary()
    void episodes.reload()
  },
})

const rangeError = computed(() => {
  if (
    startedFrom.value !== '' &&
    startedTo.value !== '' &&
    startedFrom.value >= startedTo.value
  ) {
    return '起始时间必须早于结束时间'
  }
  return null
})

function currentQueryFilters(): hvac.StartupPredictionSummaryFilters {
  return {
    running_set: setFilter.value || undefined,
    prediction_source: sourceFilter.value || undefined,
    model_version_id: versionFilter.value || undefined,
    started_at__gte: startedFrom.value || undefined,
    started_at__lt: startedTo.value || undefined,
  }
}

async function loadSummary(): Promise<void> {
  if (props.roomId === '' || rangeError.value !== null) return
  summaryLoading.value = true
  summaryError.value = null
  await summaryFetch.run<StartupPredictionSummary | ShutdownPredictionSummary>(
    (signal) =>
      isShutdown.value
        ? hvac.getShutdownPredictionSummary(
            props.roomId,
            currentQueryFilters(),
            signal,
          )
        : hvac.getStartupPredictionSummary(
            props.roomId,
            currentQueryFilters(),
            signal,
          ),
    {
      ok: (data) => {
        summary.value = data
        backfill.setLatest(data.latest_backfill)
      },
      fail: (caught) => {
        summaryError.value = describeError(caught)
      },
      settled: () => {
        summaryLoading.value = false
      },
    },
  )
}

const episodes = useCursorPages<AnyPredictionEpisode, string>(
  (after, signal) => {
    const query = {
      ...currentQueryFilters(),
      outcome: 'usable',
      include_excluded: false,
      has_prediction: true,
      limit: pageSize.value,
      ...(after === null ? {} : { after }),
    }
    return isShutdown.value
      ? hvac.listShutdownEpisodes(props.roomId, query, signal)
      : hvac.listStartupEpisodes(props.roomId, query, signal)
  },
  describeError,
)

const sourceOptions = predictionSourceOptions()
const versionOptions = computed(() =>
  versionFilterOptions(summary.value?.versions ?? []),
)
const setOptions = computed(() => {
  const fromPoints = (summary.value?.points ?? []).map(
    (point) => point.running_set,
  )
  return runningSetFilterOptions([...(props.servingSets ?? []), ...fromPoints])
})
const detailRows = computed(() =>
  toComparisonRows(episodes.items.value, summary.value?.versions ?? []),
)
const activeJobProgress = computed(() =>
  backfillProgress(backfill.latest.value),
)

function onSourceChange(value: string): void {
  if (value === '' || value === 'recorded' || value === 'backfilled') {
    sourceFilter.value = value
  }
}

async function onBackfill(): Promise<void> {
  const isRecompute = shouldRecomputeBackfilled.value
  const label = actionLabel.value
  const confirmed = await confirm.ask({
    title: `补全历史${label}预测`,
    message: isRecompute
      ? `将使用当前生效${label}模型补全缺失记录，并重算已有的「历史补全」记录；已有「真实记录」将被严格保留不被覆盖。`
      : `将使用当前生效${label}模型，仅为尚无预测值的历史${label}事件补全预测时长；已有预测记录不会被覆盖。`,
    confirmText: '开始补全',
  })
  if (!confirmed) return
  await backfill.trigger(isRecompute)
}

function reloadAll(): void {
  if (props.roomId === '' || rangeError.value !== null) return
  void loadSummary()
  void episodes.reload()
}

watch(
  [() => props.roomId, () => props.kind],
  () => {
    sourceFilter.value = ''
    versionFilter.value = ''
    setFilter.value = ''
    startedFrom.value = ''
    startedTo.value = ''
    summary.value = null
    reloadAll()
  },
  { immediate: true },
)

watch([sourceFilter, versionFilter, setFilter, startedFrom, startedTo], () => {
  reloadAll()
})

watch(pageSize, () => {
  if (props.roomId !== '' && rangeError.value === null) {
    void episodes.reload()
  }
})

onBeforeUnmount(() => {
  summaryFetch.cancel()
  episodes.cancel()
})
</script>

<template>
  <DtCard class="min-w-0" aria-label="历史与线上预测对比">
    <div class="flex flex-col gap-4">
      <header class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="m-0 text-base font-semibold text-text-primary">
            {{ isShutdown ? '历史 / 线上关机预测对比' : '历史 / 线上预测对比' }}
          </h2>
          <DtHelpTip
            label="历史与线上预测对比说明"
            :text="`按房间汇总全部可用且未人工排除的${actionLabel}事件：区分${actionLabel}当时生效模型记录的「真实记录」与当前模型回填的「历史补全」，并分别统计 0 分钟与${isShutdown ? '延迟失标' : '等待事件'}误差。`"
          />
          <DtTag
            v-if="summary !== null && summary.missing_predictions > 0"
            size="sm"
            intent="warning"
          >
            未预测 {{ summary.missing_predictions }} 条
          </DtTag>
        </div>

        <PermGuard :codes="[PERMISSION_CODES.acManage]">
          <div class="flex flex-wrap items-center gap-3">
            <DtCheckbox
              v-model="shouldRecomputeBackfilled"
              label="重算历史补全"
              :disabled="backfill.isActive.value || backfill.submitting.value"
            />
            <DtButton
              size="sm"
              variant="outline"
              :loading="backfill.submitting.value"
              :disabled="backfill.isActive.value || roomId === ''"
              @click="onBackfill"
            >
              补全历史预测
            </DtButton>
          </div>
        </PermGuard>
      </header>

      <div
        v-if="backfill.isActive.value && backfill.latest.value !== null"
        class="flex items-center gap-3 rounded-md border border-border-subtle bg-surface-base px-3 py-2"
      >
        <DtProgress class="flex-1" :value="activeJobProgress" />
        <span
          class="whitespace-nowrap text-xs text-text-secondary tabular-nums"
        >
          正在补全 {{ backfill.latest.value.processed_count }} /
          {{ backfill.latest.value.total_count }}（已生成
          {{ backfill.latest.value.predicted_count }}）
        </span>
      </div>

      <DtNotice
        v-if="
          !backfill.isActive.value && backfill.latest.value?.status === 'failed'
        "
        intent="danger"
      >
        最近一次历史预测补全失败：{{
          backfill.latest.value.error || '未知错误'
        }}
      </DtNotice>

      <div class="flex flex-wrap items-end gap-3">
        <div class="w-36">
          <DtSelect
            size="sm"
            label="预测来源"
            :model-value="sourceFilter"
            :options="sourceOptions"
            @update:model-value="onSourceChange"
          />
        </div>
        <div class="w-52">
          <DtSelect
            size="sm"
            label="模型版本"
            :model-value="versionFilter"
            :options="versionOptions"
            @update:model-value="versionFilter = $event"
          />
        </div>
        <div class="w-44">
          <DtSelect
            size="sm"
            label="运行组合"
            :model-value="setFilter"
            :options="setOptions"
            @update:model-value="setFilter = $event"
          />
        </div>
        <div class="w-48">
          <DtDateTimeInput
            v-model="startedFrom"
            size="sm"
            label="起始时间"
            :aria-invalid="rangeError !== null"
          />
        </div>
        <div class="w-48">
          <DtDateTimeInput
            v-model="startedTo"
            size="sm"
            label="结束时间"
            :aria-invalid="rangeError !== null"
          />
        </div>
      </div>

      <p v-if="rangeError" role="alert" class="m-0 text-xs text-state-danger">
        {{ rangeError }}
      </p>

      <DtNotice v-if="summaryError" intent="danger">
        {{ summaryError }}
        <DtButton size="sm" variant="ghost" @click="reloadAll">重试</DtButton>
      </DtNotice>

      <div
        v-else-if="summaryLoading && summary === null"
        class="flex items-center gap-2 py-6 text-sm text-text-secondary"
      >
        <DtSpinner :size="16" />
        <span>正在读取历史预测对比…</span>
      </div>

      <template v-else-if="summary !== null">
        <StartupPredictionSummaryCards :kind="props.kind" :summary="summary" />

        <StartupPredictionCharts
          :kind="props.kind"
          :points="summary.points"
          :is-truncated="summary.is_points_truncated"
        />

        <h3 class="m-0 text-sm font-semibold text-text-primary">
          已预测{{ actionLabel }}明细
        </h3>
        <DtDataView
          class="min-w-0"
          view="table"
          :columns="DETAIL_COLUMNS"
          :rows="detailRows"
          :loading="episodes.loading.value"
          :error="episodes.problem.value"
          :layout="{
            toggle: false,
            minWidth: '52rem',
            fixedLayout: true,
            fill: false,
          }"
          :empty="{
            title: `暂无符合条件的已预测${actionLabel}事件`,
            hint: '调整筛选条件或执行历史预测补全后可在此逐条核对。',
          }"
          @retry="episodes.reload"
        >
          <template #cell-started="{ row }">
            <span class="whitespace-nowrap">{{ row.started }}</span>
          </template>
          <template #cell-combination="{ row }">
            <span class="block truncate text-xs" :title="row.combination">
              {{ row.combination }}
            </span>
          </template>
          <template #cell-actual="{ row }">
            <span class="whitespace-nowrap tabular-nums">{{ row.actual }}</span>
          </template>
          <template #cell-predicted="{ row }">
            <span class="whitespace-nowrap tabular-nums">
              {{ row.predicted }}
            </span>
          </template>
          <template #cell-error="{ row }">
            <span class="whitespace-nowrap tabular-nums">{{ row.error }}</span>
          </template>
          <template #cell-source="{ row }">
            <DtTag size="sm" :intent="row.sourceIntent">
              {{ row.sourceLabel }}
            </DtTag>
          </template>
          <template #cell-version="{ row }">
            <span class="block truncate text-xs" :title="row.versionTitle">
              {{ row.versionLabel }}
            </span>
          </template>
          <template #pagination>
            <DtPagination
              class="dt-data-view__pager shrink-0"
              :aria-label="`已预测${actionLabel}明细翻页`"
              :page="episodes.pageNumber.value"
              :size="pageSize"
              :cursor="{
                count: detailRows.length,
                hasNext: episodes.hasNext.value,
              }"
              :disabled="episodes.loading.value"
              @update:page="episodes.goToPage"
              @update:size="pageSize = $event"
            />
          </template>
        </DtDataView>
      </template>
    </div>
  </DtCard>
</template>
