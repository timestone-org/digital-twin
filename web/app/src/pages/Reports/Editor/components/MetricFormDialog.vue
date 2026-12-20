<script setup lang="ts">
/**
 * @fileoverview 添加或编辑一条报告指标的弹窗（统一支持采集、第三方 API、台账与表达式指标）。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { DtButton, DtInput, DtModal, DtNotice, DtSelect } from '@dt/ui'
import type {
  DatasetTableSummary,
  ReportBody,
  ReportMetric,
} from '@dt/contracts'
import { listDatasetColumns } from '@/api/dataset'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import {
  AGGREGATIONS,
  ANCHORS,
  PERIODS,
  TEXT_MODES,
  metricFields,
} from '../scripts/metricModes'
import { WINDOW_PATTERN } from '../scripts/nodeForm'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    /** 正在编辑的指标；null 为添加。 */
    metric: ReportMetric | null
    metrics: ReportMetric[]
    tables: DatasetTableSummary[]
    apiSources?: NonNullable<ReportBody['api_sources']>
    collectSources?: NonNullable<ReportBody['collect_sources']>
  }>(),
  { apiSources: () => [], collectSources: () => [] },
)
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  save: [value: ReportMetric[]]
}>()

const name = ref('')
const tableId = ref('')
const key = ref('')
const expression = ref('')
const mode = ref('window_agg')
const offset = ref('0')
const windowText = ref('')
const anchor = ref<'period' | 'latest'>('period')
const unit = ref('')
const columns = ref<{ key: string; name: string }[]>([])
const error = ref('')
const isLoading = ref(false)
const initial = ref('')
const raced = useRacedFetch()
let pendingKey = ''

const editing = computed(() => props.metric?.name ?? null)
const isApi = computed(() => tableId.value.startsWith('api:'))
const isCollect = computed(() => tableId.value.startsWith('collect:'))
const hasOwnPeriod = computed(() => isApi.value || isCollect.value)

const tableOptions = computed(() => [
  ...props.collectSources.map((source) => ({
    value: `collect:${source.code}`,
    label: `采集 · ${source.name}（${source.mode === 'live' ? '实时' : '归档'}）`,
  })),
  ...props.apiSources.map((source) => ({
    value: `api:${source.code}`,
    label: `API · ${source.name}`,
  })),
  ...props.tables.map((table) => ({
    value: table.id,
    label: `台账 · ${table.name}`,
  })),
])

const columnOptions = computed(() =>
  columns.value.map((column) => ({ value: column.key, label: column.name })),
)

const isTextApiField = computed(() => {
  const source = props.apiSources.find(
    (item) => `api:${item.code}` === tableId.value,
  )
  const type =
    source?.columns.find((column) => column.key === key.value)?.data_type ??
    'number'
  return type !== 'number'
})

const availableModes = computed(() =>
  isTextApiField.value
    ? AGGREGATIONS.filter((item) => TEXT_MODES.has(item.value))
    : AGGREGATIONS,
)

const presetOffsetValue = computed(() => {
  const trimmed = offset.value.trim()
  return PERIODS.some((item) => item.value === trimmed) ? trimmed : ''
})

const snapshot = computed(() =>
  JSON.stringify([
    name.value,
    tableId.value,
    key.value,
    expression.value,
    mode.value,
    offset.value,
    windowText.value,
    anchor.value,
    unit.value,
  ]),
)
const isDirty = computed(
  () => props.modelValue && snapshot.value !== initial.value,
)

watch(isTextApiField, (text) => {
  if (text && !TEXT_MODES.has(mode.value)) mode.value = 'latest'
})

/** 根据所选数据来源同步字段选项列表。 @param id 数据来源标识 */
function syncColumns(id: string): void {
  key.value = ''
  columns.value = []
  error.value = ''
  if (!id) {
    raced.cancel()
    isLoading.value = false
    return
  }
  if (id.startsWith('collect:')) {
    raced.cancel()
    const source = props.collectSources.find(
      (item) => `collect:${item.code}` === id,
    )
    columns.value = (source?.points ?? []).map((pt) => ({
      key: pt.key,
      name: pt.unit ? `${pt.name} (${pt.unit})` : pt.name,
    }))
    takePendingKey()
    isLoading.value = false
    return
  }
  if (id.startsWith('api:')) {
    raced.cancel()
    columns.value =
      props.apiSources.find((source) => `api:${source.code}` === id)?.columns ??
      []
    takePendingKey()
    isLoading.value = false
    return
  }
  isLoading.value = true
  void raced.run(() => listDatasetColumns(id), {
    ok: (items) => {
      columns.value = items
      takePendingKey()
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      isLoading.value = false
    },
  })
}

watch(tableId, syncColumns)

watch(
  () => props.tables.length,
  () => {
    if (props.modelValue && props.metric && !tableId.value) {
      const resolved = existingSource(props.metric)
      if (resolved) {
        pendingKey = props.metric.key ?? ''
        tableId.value = resolved
      }
    }
  },
)

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      load(props.metric)
      return
    }
    raced.cancel()
    isLoading.value = false
  },
  { immediate: true },
)

onBeforeUnmount(() => raced.cancel())

/** 换来源会清空字段；打开编辑时的那次换来源要把原字段放回去。 */
function takePendingKey(): void {
  const restoring = pendingKey !== ''
  key.value = pendingKey
  pendingKey = ''
  if (restoring) initial.value = snapshot.value
}

/** 解析指标对应的来源标识。 @param metric 报告指标 */
function existingSource(metric: ReportMetric): string {
  if (metric.table?.startsWith('api:') || metric.table?.startsWith('collect:'))
    return metric.table
  return props.tables.find((table) => table.code === metric.table)?.id ?? ''
}

/** 将指标数据加载到表单。 @param metric 待编辑指标，新建时为空 */
function load(metric: ReportMetric | null): void {
  const fields = metricFields(metric)
  error.value = ''
  name.value = fields.name
  expression.value = fields.expression
  mode.value = fields.mode
  offset.value = fields.offset
  windowText.value = fields.window
  anchor.value = fields.anchor
  unit.value = fields.unit
  const next = metric ? existingSource(metric) : ''
  const unchanged = tableId.value === next
  pendingKey = fields.key
  tableId.value = next
  if (unchanged) syncColumns(next)
  initial.value = snapshot.value
}

/** 设置时间锚点。 @param value 锚点取值 */
function setAnchor(value: string): void {
  anchor.value = value === 'latest' ? 'latest' : 'period'
}

/** 应用预设报告期偏移。 @param value 偏移取值 */
function applyPresetOffset(value: string): void {
  if (value) offset.value = value
}

/** 校验并提交指标配置。 */
function save(): void {
  const table = props.tables.find((item) => item.id === tableId.value)
  error.value = nameError() || bindingError(table)
  if (error.value) return
  const metric = metricDraft(table)
  emit(
    'save',
    editing.value
      ? props.metrics.map((item) =>
          item.name === editing.value ? metric : item,
        )
      : [...props.metrics, metric],
  )
  emit('update:modelValue', false)
}

/** 校验指标名称与单位。 */
function nameError(): string {
  const trimmed = name.value.trim()
  if (!trimmed) return '请输入指标名称'
  if (trimmed.length > 64) return '指标名称不能超过 64 个字符'
  if (/[{}]/u.test(trimmed)) return '指标名称不能包含花括号 { }'
  if (
    props.metrics.some(
      (item) => item.name === trimmed && item.name !== editing.value,
    )
  )
    return '指标名称已存在，请使用其他名称'
  if (unit.value.trim().length > 32) return '单位不能超过 32 个字符'
  return ''
}

const MAX_METRIC_EXPR_LENGTH = 2000 // 指标表达式最大长度

/** 校验指标表达式内容与长度。 */
function expressionError(): string {
  const trimmed = expression.value.trim()
  if (!trimmed) return '请输入指标表达式'
  if (trimmed.length > MAX_METRIC_EXPR_LENGTH)
    return `指标表达式不能超过 ${MAX_METRIC_EXPR_LENGTH} 个字符`
  return ''
}

/** 校验指标的数据绑定与取数参数。 @param table 选中的台账表摘要 */
function bindingError(table: DatasetTableSummary | undefined): string {
  if (mode.value === 'expr') return expressionError()
  if (!table && !hasOwnPeriod.value) return '请选择数据来源及有效字段'
  if (!columns.value.some((column) => column.key === key.value))
    return '请选择数据来源及有效字段'
  const trimmedOffset = offset.value.trim()
  if (
    !hasOwnPeriod.value &&
    (!/^-?\d+$/.test(trimmedOffset) || Math.abs(Number(trimmedOffset)) > 120)
  )
    return '报告期偏移必须为 -120 到 120 的整数'
  const trimmedWindow = windowText.value.trim()
  if (!hasOwnPeriod.value && mode.value === 'at_bucket' && !trimmedWindow)
    return '“指定期最新值”方式必须填写取数窗口（如 1d、1mo）'
  if (
    !hasOwnPeriod.value &&
    trimmedWindow &&
    !WINDOW_PATTERN.test(trimmedWindow)
  )
    return '取数窗口格式须如 24h、7d、12mo、1y'
  return ''
}

/** 将当前取数方式映射为聚合函数。 */
function aggregation(): NonNullable<ReportMetric['agg']> {
  switch (mode.value) {
    case 'sum':
      return 'sum'
    case 'min':
      return 'min'
    case 'max':
      return 'max'
    case 'count':
      return 'count'
    case 'delta':
      return 'delta'
    case 'first':
      return 'first'
    case 'last':
      return 'last'
    default:
      return 'avg'
  }
}

/** 将当前取数方式映射为指标模式。 */
function selectedMode(): NonNullable<ReportMetric['mode']> {
  if (mode.value === 'expr') return 'expr'
  if (mode.value === 'at_bucket') return 'at_bucket'
  return mode.value === 'latest' ? 'latest' : 'window_agg'
}

/** 根据表单内容构造待保存的指标对象。 @param table 选中的台账表摘要 */
function metricDraft(table: DatasetTableSummary | undefined): ReportMetric {
  const expressionMode = mode.value === 'expr'
  const skipPeriod = expressionMode || hasOwnPeriod.value
  return {
    ...props.metric,
    name: name.value.trim(),
    table: expressionMode
      ? null
      : hasOwnPeriod.value
        ? tableId.value
        : (table?.code ?? null),
    key: expressionMode ? null : key.value,
    mode: selectedMode(),
    agg: aggregation(),
    offset: skipPeriod ? 0 : Number(offset.value.trim()),
    expr: expressionMode ? expression.value : null,
    unit: unit.value.trim() || null,
    window: skipPeriod ? null : windowText.value.trim() || null,
    anchor: skipPeriod ? 'period' : anchor.value,
  }
}
</script>

<template>
  <DtModal
    width="48rem"
    :model-value="modelValue"
    :title="editing ? `编辑指标 · ${editing}` : '添加指标'"
    :dirty="isDirty"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="dt-form-grid">
      <DtNotice v-if="error" class="dt-form-grid__wide" intent="danger">
        {{ error }}
      </DtNotice>
      <DtInput
        v-model="name"
        label="指标名称"
        size="sm"
        :disabled="editing !== null"
        :hint="
          editing
            ? '名称用于正文和公式引用，编辑时保留名称'
            : '不超过 64 字且不含花括号，如 本期用电量'
        "
      />
      <DtSelect
        v-model="mode"
        label="取数方式"
        size="sm"
        :options="availableModes"
      />
      <template v-if="mode !== 'expr'">
        <DtSelect
          v-model="tableId"
          label="数据来源"
          size="sm"
          :options="tableOptions"
        />
        <DtSelect
          v-model="key"
          label="数据字段"
          size="sm"
          :options="columnOptions"
          :disabled="isLoading || !tableId"
        />
        <DtNotice v-if="hasOwnPeriod" class="dt-form-grid__wide" intent="info">
          {{
            isCollect
              ? '采集来源的实时/归档模式与报告期已在采集数据源配置。'
              : '第三方 API 来源的报告期与参数已在 API 数据源配置。'
          }}
        </DtNotice>
        <template v-else>
          <DtSelect
            :model-value="presetOffsetValue"
            label="常用报告期"
            size="sm"
            :options="PERIODS"
            placeholder="自定义偏移"
            @update:model-value="applyPresetOffset"
          />
          <DtInput
            v-model="offset"
            label="报告期偏移"
            size="sm"
            hint="0 为本期，-1 为上期，支持 -120～120"
          />
          <DtInput
            v-model="windowText"
            label="取数窗口（可选）"
            size="sm"
            placeholder="留空为整个报告期，如 24h、7d、12mo"
          />
          <DtSelect
            :model-value="anchor"
            label="时间锚点"
            size="sm"
            :options="ANCHORS"
            @update:model-value="setAnchor"
          />
        </template>
      </template>
      <DtInput
        v-else
        v-model="expression"
        class="dt-form-grid__wide"
        label="指标表达式"
        size="sm"
        placeholder="({本期}-{上期})/{上期}*100"
      />
      <DtInput
        v-model="unit"
        label="单位（可选）"
        size="sm"
        placeholder="例如 kWh、%、万元"
      />
    </div>
    <template #footer>
      <DtButton
        size="sm"
        variant="ghost"
        intent="neutral"
        @click="emit('update:modelValue', false)"
      >
        {{ editing ? '取消编辑' : '取消' }}
      </DtButton>
      <DtButton size="sm" icon="check" :disabled="isLoading" @click="save">
        {{ editing ? '保存指标修改' : '确认添加' }}
      </DtButton>
    </template>
  </DtModal>
</template>
