<script setup lang="ts">
/**
 * @fileoverview 报告指标列表：检索、分批显示、引用计数、插入与删除确认；添加和编辑走弹窗。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  DtButton,
  DtCard,
  DtIconButton,
  DtInput,
  DtNotice,
  DtTag,
  useConfirm,
} from '@dt/ui'
import type {
  DatasetTableSummary,
  ReportBody,
  ReportDocument,
  ReportMetric,
} from '@dt/contracts'
import { listDatasetTables } from '@/api/dataset'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import {
  AGGREGATIONS,
  existingMode,
  filterMetrics,
  metricUsageCount,
} from '../scripts/metricModes'
import MetricFormDialog from './MetricFormDialog.vue'

const props = withDefaults(
  defineProps<{
    modelValue: ReportMetric[]
    disabled: boolean
    apiSources?: NonNullable<ReportBody['api_sources']>
    collectSources?: NonNullable<ReportBody['collect_sources']>
    document?: ReportDocument | null
  }>(),
  { apiSources: () => [], collectSources: () => [], document: null },
)
const emit = defineEmits<{
  'update:modelValue': [value: ReportMetric[]]
  insert: [expression: string]
}>()

const PAGE_SIZE = 50 // 指标列表每批展示条数
const SEARCH_THRESHOLD = 10 // 显示检索框的最小指标数
const tables = ref<DatasetTableSummary[]>([])
const error = ref('')
const query = ref('')
const shown = ref(PAGE_SIZE)
const formOpen = ref(false)
const editingMetric = ref<ReportMetric | null>(null)
const catalog = useRacedFetch()
const confirm = useConfirm()

const matched = computed(() =>
  filterMetrics(props.modelValue, query.value, describe),
)
const visible = computed(() => matched.value.slice(0, shown.value))

watch(query, () => {
  shown.value = PAGE_SIZE
})

onMounted(
  () =>
    void catalog.run(
      async () => {
        const result: DatasetTableSummary[] = []
        for (let page = 1; page <= 50; page += 1) {
          const found = await listDatasetTables({ page, size: 200 })
          result.push(...found.items)
          if (result.length >= found.total || !found.items.length) return result
        }
        throw new Error('台账目录超过加载上限')
      },
      {
        ok: (items) => {
          tables.value = items
        },
        fail: (caught) => {
          error.value = describeError(caught)
        },
        settled: () => undefined,
      },
    ),
)
onBeforeUnmount(() => catalog.cancel())

/** 打开添加或编辑指标弹窗。 @param metric 待编辑指标，新建时为空 */
function openForm(metric: ReportMetric | null): void {
  editingMetric.value = metric
  formOpen.value = true
}

/** 计算指标在正文与表达式中的引用次数。 @param metric 目标指标 */
function usageOf(metric: ReportMetric): number {
  return metricUsageCount(metric.name, props.modelValue, props.document)
}

/** 移除指定指标并在被引用时请求确认。 @param metric 待移除指标 */
async function remove(metric: ReportMetric): Promise<void> {
  const count = usageOf(metric)
  if (count > 0) {
    const ok = await confirm.ask({
      title: '移除已引用指标',
      message: `指标「${metric.name}」当前被正文或表达式引用了 ${count} 次，移除后对应位置将校验报错。仍要移除吗？`,
      danger: true,
    })
    if (!ok) return
  }
  emit(
    'update:modelValue',
    props.modelValue.filter((item) => item.name !== metric.name),
  )
}

/** 获取指标数据来源的展示名称。 @param metric 目标指标 */
function sourceName(metric: ReportMetric): string {
  const collect = props.collectSources.find(
    (source) => `collect:${source.code}` === metric.table,
  )
  if (collect) return `采集·${collect.name}`
  const api = props.apiSources.find(
    (source) => `api:${source.code}` === metric.table,
  )
  if (api) return `API·${api.name}`
  const table = tables.value.find((item) => item.code === metric.table)
  return table?.name ?? metric.table ?? '未配置来源'
}

/** 获取指标报告期偏移的展示文案。 @param metric 目标指标 */
function periodLabel(metric: ReportMetric): string {
  const collect = props.collectSources.find(
    (source) => `collect:${source.code}` === metric.table,
  )
  if (collect) {
    if (collect.mode === 'live') return '实时'
    const offset = collect.offset ?? 0
    return offset === 0 ? '本期' : offset === -1 ? '上期' : `偏移 ${offset} 期`
  }
  const api = props.apiSources.find(
    (source) => `api:${source.code}` === metric.table,
  )
  const offset = api ? (api.offset ?? 0) : (metric.offset ?? 0)
  if (offset === 0) return '本期'
  if (offset === -1) return '上期'
  return `偏移 ${offset} 期`
}

/** 生成指标的摘要描述文本。 @param metric 目标指标 */
function describe(metric: ReportMetric): string {
  if (metric.mode === 'expr') return metric.expr ?? '指标表达式'
  const label =
    AGGREGATIONS.find((item) => item.value === existingMode(metric))?.label ??
    '期内均值'
  return [
    sourceName(metric),
    metric.key ?? '',
    label,
    periodLabel(metric),
    ...(metric.unit ? [metric.unit] : []),
  ].join(' · ')
}
</script>

<template>
  <DtCard title="报告指标" icon="activity" padding="sm">
    <div class="flex flex-col gap-3">
      <p class="text-sm text-text-secondary">
        从采集、第三方 API
        或台账字段构建指标，也可编写同比/环比计算公式，一键插入正文。
      </p>
      <DtButton
        v-if="!disabled"
        size="sm"
        variant="outline"
        icon="plus"
        @click="openForm(null)"
      >
        添加指标
      </DtButton>
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
      <DtInput
        v-if="props.modelValue.length > SEARCH_THRESHOLD"
        v-model="query"
        size="sm"
        aria-label="检索指标"
        placeholder="按名称、字段或来源检索"
        :hint="`共 ${props.modelValue.length} 条，匹配 ${matched.length} 条`"
      />
      <div
        v-for="metric in visible"
        :key="metric.name"
        class="flex flex-col gap-1 rounded border border-border-subtle p-2"
      >
        <div class="flex items-center gap-1.5">
          <DtTag class="min-w-0 flex-1" intent="info" :title="metric.name">
            <span class="min-w-0 truncate">{{ metric.name }}</span>
          </DtTag>
          <DtTag
            v-if="usageOf(metric) > 0"
            size="sm"
            intent="neutral"
            :title="`已被引用 ${usageOf(metric)} 次`"
          >
            {{ usageOf(metric) }}处
          </DtTag>
          <DtButton
            v-if="!disabled"
            size="sm"
            variant="ghost"
            icon="plus"
            @click="emit('insert', `{${metric.name}}`)"
          >
            插入
          </DtButton>
          <DtIconButton
            v-if="!disabled"
            size="sm"
            variant="ghost"
            icon="pencil"
            :label="`编辑指标 ${metric.name}`"
            @click="openForm(metric)"
          />
          <DtIconButton
            v-if="!disabled"
            size="sm"
            variant="ghost"
            intent="danger"
            icon="trash"
            :label="`移除指标 ${metric.name}`"
            @click="remove(metric)"
          />
        </div>
        <p class="break-words text-xs text-text-secondary">
          {{ describe(metric) }}
        </p>
      </div>
      <p
        v-if="query && !matched.length"
        class="text-center text-sm text-text-secondary"
      >
        没有匹配的指标
      </p>
      <DtButton
        v-if="matched.length > shown"
        size="sm"
        variant="ghost"
        @click="shown += PAGE_SIZE"
      >
        再显示 {{ Math.min(PAGE_SIZE, matched.length - shown) }} 条（还剩
        {{ matched.length - shown }} 条）
      </DtButton>
    </div>
    <MetricFormDialog
      v-model="formOpen"
      :metric="editingMetric"
      :metrics="props.modelValue"
      :tables="tables"
      :api-sources="props.apiSources"
      :collect-sources="props.collectSources"
      @save="emit('update:modelValue', $event)"
    />
  </DtCard>
</template>
