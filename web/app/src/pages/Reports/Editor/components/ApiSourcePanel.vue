<script setup lang="ts">
/** @fileoverview 生成时第三方 HTTP/HTTPS API 数据源配置、在线连接入口与一键探针识别。 */
import { computed, onBeforeUnmount, ref } from 'vue'
import {
  DtButton,
  DtCard,
  DtCheckbox,
  DtHelpTip,
  DtIconButton,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtTextarea,
} from '@dt/ui'
import type {
  ReportApiProbe,
  ReportDocument,
  ReportMetric,
  ReportTemplate,
} from '@dt/contracts'
import { probeReportApiSource, reportApiConnections } from '@/api/reports'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import { useFormDirty } from '@/composables/useFormDirty'
import ApiConnectionDialog from './ApiConnectionDialog.vue'
import ApiDateParam from './ApiDateParam.vue'
import ApiListMapping from './ApiListMapping.vue'
import {
  MAX_API_COLUMNS,
  MAX_API_SOURCES,
  TIME_WINDOW_MODES,
  columnsFromProbe,
  jsonObject,
  metricsForSource,
  queryObject,
  sourceIsUsed,
  validateSource,
  type ApiColumn,
  type ApiSource,
} from '../scripts/apiSourceForm'

const props = withDefaults(
  defineProps<{
    modelValue: ApiSource[]
    metrics: ReportMetric[]
    document: ReportDocument
    disabled: boolean
    period?: string
    granularity?: ReportTemplate['granularity']
  }>(),
  { period: '', granularity: 'month' },
)
const emit = defineEmits<{
  'update:modelValue': [value: ApiSource[]]
  'create-metrics': [value: ReportMetric[]]
}>()

const isOpen = ref(false)
const isConnDialogOpen = ref(false)
const editing = ref<string | null>(null)
const connections = ref<{ code: string; name: string }[]>([])
const isLoading = ref(false)
const isProbing = ref(false)
const probeResult = ref<ReportApiProbe | null>(null)
const error = ref('')
const panelError = ref('')
const form = ref<ApiSource>(emptySource())
const query = ref('{}')
const body = ref('{}')
const offsetText = ref('0')
const columns = ref<(ApiColumn & { id: string })[]>([])
const dirty = useFormDirty(
  [form, query, body, offsetText, columns],
  () => isOpen.value,
)
const raced = useRacedFetch()
const probeFetch = useRacedFetch()
let columnSequence = 0

const connectionOptions = computed(() =>
  connections.value.map((item) => ({ value: item.code, label: item.name })),
)
// 请求方式选项
const METHODS = [
  { value: 'GET', label: 'GET 查询' },
  { value: 'POST', label: 'POST 查询' },
]
// 字段数据类型选项
const TYPES = [
  { value: 'number', label: '数值' },
  { value: 'text', label: '文本' },
  { value: 'boolean', label: '是/否' },
]
// 响应数据布局选项
const SHAPES = [
  { value: 'auto', label: '对象或数组（每条记录一行）' },
  { value: 'single', label: '列表（每项映射为一列）' },
]
// 报告期变量提示文本
const DATE_VAR_HINT =
  '可用报告期变量（花括号内无空格）：{{period}}、{{start}}、{{end}}、{{start_date}}、{{end_date}}、{{timezone}}；日期运算支持 {{year}}、{{month-1}}、{{month-1:YYYY-MM}}。'
/** 构造空的 API 数据源配置。 */
function emptySource(): ApiSource {
  return {
    code: '',
    name: '',
    connection: '',
    path: '/',
    method: 'GET',
    query: {},
    body: null,
    rows_pointer: '',
    row_shape: 'auto',
    time_pointer: null,
    time_window_mode: 'filter',
    allow_missing_fields: true,
    columns: [],
    offset: 0,
  }
}
/** 加载当前可用的已授权 HTTP 连接列表。 */
function loadConnections(): void {
  isLoading.value = true
  error.value = ''
  void raced.run((signal) => reportApiConnections(signal), {
    ok: (value) => {
      connections.value = value
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      isLoading.value = false
    },
  })
}
/** 打开数据源配置弹窗并初始化表单。 @param source 原数据源配置 @param copy 是否按副本模式新建 */
function open(source?: ApiSource, copy = false): void {
  if (props.disabled) return
  if ((!source || copy) && props.modelValue.length >= MAX_API_SOURCES) {
    panelError.value = `最多只能配置 ${MAX_API_SOURCES} 个 API 数据源`
    return
  }
  editing.value = source && !copy ? source.code : null
  const next = source
    ? {
        ...source,
        query: { ...source.query },
        columns: source.columns.map((column) => ({ ...column })),
      }
    : emptySource()
  if (copy) copyIdentity(next)
  form.value = next
  query.value = JSON.stringify(next.query ?? {}, null, 2)
  body.value = JSON.stringify(next.body ?? {}, null, 2)
  offsetText.value = String(next.offset ?? 0)
  const mapped: ApiColumn[] = next.columns.length
    ? next.columns
    : [{ key: 'value', name: '数值', pointer: '/value', data_type: 'number' }]
  columns.value = mapped.map((column) => ({
    ...column,
    id: `column-${++columnSequence}`,
  }))
  error.value = ''
  panelError.value = ''
  probeResult.value = null
  isOpen.value = true
  loadConnections()
}
/** 为复制的数据源生成唯一编码与名称。 @param next 待修改的数据源草稿 */
function copyIdentity(next: ApiSource): void {
  let suffix = 1
  let code = `${next.code.slice(0, 52)}_copy`
  while (props.modelValue.some((item) => item.code === code)) {
    suffix += 1
    code = `${next.code.slice(0, 52)}_copy${suffix}`
  }
  next.code = code
  next.name = `${next.name} 副本`
}
/** 设置响应数据布局方式。 @param value 布局取值 */
function setShape(value: string): void {
  if (value === 'auto' || value === 'single') form.value.row_shape = value
}
/** 设置时间窗口处理模式。 @param value 处理模式取值 */
function setWindowMode(value: string): void {
  if (value === 'strict' || value === 'filter' || value === 'ignore') {
    form.value.time_window_mode = value
  }
}
/** 使用解析后的字段列表替换当前映射列。 @param parsed 解析得到的字段列表 */
function applySample(parsed: ApiColumn[]): void {
  columns.value = parsed.map((column) => ({
    ...column,
    id: `column-${++columnSequence}`,
  }))
}
/** 将日期参数追加到查询参数或请求体中。 @param name 参数名 @param token 日期占位符 */
function addDateParam(name: string, token: string): void {
  error.value = ''
  try {
    if (form.value.method === 'POST') {
      const next = { ...jsonObject(body.value, '请求体'), [name]: token }
      body.value = JSON.stringify(next, null, 2)
    } else {
      const next = { ...queryObject(query.value), [name]: token }
      query.value = JSON.stringify(next, null, 2)
    }
  } catch (caught) {
    error.value =
      caught instanceof Error ? caught.message : describeError(caught)
  }
}
/** 发起接口探针请求并回填推荐字段配置。 */
async function runProbe(): Promise<void> {
  error.value = ''
  probeResult.value = null
  if (!form.value.connection) {
    error.value = '请先选择一个已授权连接，再测试接口'
    return
  }
  let parsedQuery: Record<string, string>
  let parsedBody: Record<string, unknown> | null = null
  try {
    parsedQuery = queryObject(query.value)
    if (form.value.method === 'POST') {
      parsedBody = jsonObject(body.value, '请求体')
    }
  } catch (caught) {
    error.value =
      caught instanceof Error ? caught.message : describeError(caught)
    return
  }
  const probePeriod =
    props.period.trim() ||
    (props.granularity === 'day'
      ? '2026-01-01'
      : props.granularity === 'year'
        ? '2026'
        : props.granularity === 'quarter'
          ? '2026Q1'
          : '2026-01')
  const trimmedOffset = offsetText.value.trim()
  const offset = /^-?\d+$/.test(trimmedOffset) ? Number(trimmedOffset) : 0
  isProbing.value = true
  await probeFetch.run(
    (signal) =>
      probeReportApiSource(
        {
          connection: form.value.connection,
          path: form.value.path.trim() || '/',
          method: form.value.method ?? 'GET',
          query: parsedQuery,
          body: parsedBody,
          rows_pointer: form.value.rows_pointer ?? '',
          row_shape: form.value.row_shape ?? 'auto',
          period: probePeriod,
          granularity: props.granularity,
          offset,
        },
        signal,
      ),
    {
      ok: (result) => {
        probeResult.value = result
        form.value.rows_pointer = result.detected_rows_pointer
        form.value.row_shape = result.detected_row_shape
        if (result.suggested_time_pointer) {
          form.value.time_pointer = result.suggested_time_pointer
        }
        if ((result.suggested_columns?.length ?? 0) > 0) {
          const mapped = columnsFromProbe(result, columns.value)
          applySample(mapped)
        }
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        isProbing.value = false
      },
    },
  )
}
/** 根据数据源字段批量生成未重名的报告指标。 @param source 目标 API 数据源 */
function createMetrics(source: ApiSource): void {
  const created = metricsForSource(source, props.metrics)
  panelError.value = created.length
    ? ''
    : `“${source.name}”的字段都已有指标，或与现有指标重名。`
  if (created.length) emit('create-metrics', created)
}
/** 追加一条空白映射字段。 */
function addColumn(): void {
  columns.value = [
    ...columns.value,
    {
      id: `column-${++columnSequence}`,
      key: `field_${columnSequence}`,
      name: '新字段',
      pointer: '',
      data_type: 'number',
    },
  ]
}
/** 设置接口请求方式。 @param value HTTP 方法 */
function setMethod(value: string): void {
  if (value === 'GET' || value === 'POST') form.value.method = value
}
/** 设置指定映射字段的数据类型。 @param column 目标映射字段 @param value 数据类型取值 */
function setType(column: ApiColumn, value: string): void {
  if (value === 'number' || value === 'text' || value === 'boolean')
    column.data_type = value
}
/** 校验并保存当前 API 数据源配置。 */
function save(): void {
  error.value = ''
  try {
    const trimmedOffset = offsetText.value.trim()
    if (trimmedOffset !== '' && !/^-?\d+$/.test(trimmedOffset)) {
      throw new Error('报告期偏移须为 -120 到 120 的整数')
    }
    const next: ApiSource = {
      ...form.value,
      code: form.value.code.trim(),
      name: form.value.name.trim(),
      query: queryObject(query.value),
      body:
        form.value.method === 'POST' ? jsonObject(body.value, '请求体') : null,
      columns: columns.value.map(({ key, name, pointer, data_type }) => ({
        key: key.trim(),
        name: name.trim(),
        pointer,
        data_type: data_type ?? 'number',
      })),
      time_pointer: form.value.time_pointer || null,
      time_window_mode: form.value.time_window_mode ?? 'filter',
      allow_missing_fields: form.value.allow_missing_fields ?? true,
      offset: trimmedOffset === '' ? 0 : Number(trimmedOffset),
    }
    validateSource(next)
    if (editing.value === null && props.modelValue.length >= MAX_API_SOURCES)
      throw new Error(`最多只能配置 ${MAX_API_SOURCES} 个 API 数据源`)
    if (
      props.modelValue.some(
        (item) => item.code === next.code && item.code !== editing.value,
      )
    )
      throw new Error('来源编码已存在，请使用其他编码')
    if (!connections.value.some((item) => item.code === next.connection))
      throw new Error('请选择当前可用的已授权连接')
    emit(
      'update:modelValue',
      editing.value
        ? props.modelValue.map((item) =>
            item.code === editing.value ? next : item,
          )
        : [...props.modelValue, next],
    )
    isOpen.value = false
  } catch (caught) {
    error.value =
      caught instanceof Error ? caught.message : describeError(caught)
  }
}
/** 删除未被指标或正文引用的 API 数据源。 @param source 待删除的数据源 */
function remove(source: ApiSource): void {
  panelError.value = ''
  if (sourceIsUsed(props.document, props.metrics, source.code)) {
    panelError.value = `“${source.name}”仍被指标或正文引用，请先移除引用再删除来源。`
    return
  }
  emit(
    'update:modelValue',
    props.modelValue.filter((item) => item.code !== source.code),
  )
}

onBeforeUnmount(() => {
  raced.cancel()
  probeFetch.cancel()
})
</script>

<template>
  <DtCard title="第三方 HTTP/HTTPS 数据" icon="database" padding="sm">
    <div class="flex flex-col gap-3">
      <p class="text-sm text-text-secondary">
        每次试算或生成时实时请求第三方 HTTP/HTTPS
        接口，支持在线管理连接凭据与一键识别 JSON 字段。
      </p>
      <DtNotice v-if="panelError" intent="warning">{{ panelError }}</DtNotice>
      <div
        v-for="source in modelValue"
        :key="source.code"
        class="flex flex-col gap-1 rounded border border-border-subtle p-2"
      >
        <strong class="truncate text-sm">{{ source.name }}</strong>
        <p class="text-xs text-text-secondary">
          {{ source.method }} · {{ source.columns.length }} 个字段 ·
          {{ source.offset ? `偏移 ${source.offset} 期` : '本期' }}
          {{ source.row_shape === 'single' ? '· 列表' : '' }}
        </p>
        <div v-if="!disabled" class="flex flex-wrap items-center gap-1">
          <DtButton
            size="xs"
            variant="ghost"
            icon="pencil"
            @click="open(source)"
          >
            配置
          </DtButton>
          <DtButton
            size="xs"
            variant="ghost"
            icon="copy"
            :disabled="modelValue.length >= MAX_API_SOURCES"
            @click="open(source, true)"
          >
            复制
          </DtButton>
          <DtButton
            size="xs"
            variant="ghost"
            icon="plus"
            @click="createMetrics(source)"
          >
            生成指标
          </DtButton>
          <DtIconButton
            size="sm"
            variant="ghost"
            intent="danger"
            icon="trash"
            :label="`删除 API 来源 ${source.name}`"
            @click="remove(source)"
          />
        </div>
      </div>
      <div v-if="!disabled" class="flex flex-wrap gap-2">
        <DtButton
          size="sm"
          variant="outline"
          icon="plus"
          :disabled="modelValue.length >= MAX_API_SOURCES"
          @click="open()"
        >
          添加 API 数据源
        </DtButton>
        <DtButton
          size="sm"
          variant="ghost"
          icon="settings"
          @click="isConnDialogOpen = true"
        >
          管理 HTTP 连接
        </DtButton>
      </div>
    </div>

    <DtModal
      v-model="isOpen"
      width="54rem"
      :dirty="dirty.isDirty.value"
      :title="editing ? '配置 API 数据源' : '添加 API 数据源'"
    >
      <div class="flex flex-col gap-4">
        <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
        <DtNotice intent="info">
          凭据在“管理 HTTP
          连接”中加密保存，请勿在查询参数或请求体中写入明文密钥。
        </DtNotice>
        <div class="dt-form-grid">
          <DtInput
            v-model="form.name"
            label="来源名称"
            size="sm"
            placeholder="例如 能管月度能耗"
          />
          <DtInput
            v-model="form.code"
            label="来源编码"
            size="sm"
            :disabled="editing !== null"
            hint="英文字母或下划线开头，最多 60 字符"
          />
          <DtSelect
            v-model="form.connection"
            :options="connectionOptions"
            label="已授权连接"
            size="sm"
            :disabled="isLoading"
          />
          <DtSelect
            :model-value="form.method ?? 'GET'"
            label="请求方式"
            size="sm"
            :options="METHODS"
            @update:model-value="setMethod"
          />
          <DtInput
            v-model="form.path"
            class="dt-form-grid__wide"
            label="API 相对路径"
            size="sm"
            placeholder="/api/report/monthly"
            hint="相对于所选连接，可写日期变量如 /report/{{year}}/{{month}}；查询参数填在下方"
          />
          <DtInput
            v-model="offsetText"
            label="报告期偏移"
            size="sm"
            help="以报告期为单位调整取数时间。例如生成 6 月月报时，偏移量为 -1 表示读取 5 月数据。"
            hint="取值范围 -120 至 120，0 表示本期"
          />
          <div class="flex flex-wrap items-end gap-2">
            <DtButton
              size="sm"
              variant="outline"
              icon="settings"
              @click="isConnDialogOpen = true"
            >
              管理 HTTP 连接
            </DtButton>
            <DtButton
              size="sm"
              variant="ghost"
              icon="refresh-cw"
              :loading="isLoading"
              @click="loadConnections"
            >
              刷新目录
            </DtButton>
          </div>
        </div>
        <DtNotice v-if="!isLoading && !connections.length" intent="warning">
          暂无可用连接。点击“管理 HTTP 连接”在线新建后即可选用。
        </DtNotice>
        <ApiDateParam @add="addDateParam" />
        <div class="dt-form-grid">
          <DtTextarea
            v-model="query"
            class="dt-form-grid__wide"
            label="查询参数（JSON 对象）"
            :rows="3"
            mono
            placeholder="填写查询参数 JSON 对象"
          />
          <DtTextarea
            v-if="form.method === 'POST'"
            v-model="body"
            class="dt-form-grid__wide"
            label="请求体（JSON 对象）"
            :rows="4"
            mono
          />
          <p class="dt-form-grid__wide text-xs text-text-secondary">
            {{ DATE_VAR_HINT }}
          </p>
        </div>

        <div
          class="flex flex-wrap items-center gap-3 rounded border border-border-subtle p-3"
        >
          <DtButton
            size="sm"
            variant="outline"
            icon="activity"
            :loading="isProbing"
            :disabled="!form.connection"
            @click="runProbe"
          >
            测试接口并自动识别字段
          </DtButton>
          <span class="text-xs text-text-secondary">
            自动识别记录数组路径、时间字段与数值/文本映射列，并填入下方配置
          </span>
          <DtNotice v-if="probeResult" class="w-full" intent="success">
            HTTP {{ probeResult.http_status }} · 耗时
            {{ probeResult.duration_ms }} ms · 识别到
            {{ probeResult.row_count }} 行（路径
            {{ probeResult.detected_rows_pointer || '根节点' }}，{{
              probeResult.suggested_columns?.length ?? 0
            }}
            个推荐字段）
          </DtNotice>
        </div>

        <div class="dt-form-grid">
          <DtInput
            v-model="form.rows_pointer"
            label="数据位置（JSON Pointer）"
            size="sm"
            help="从响应根节点逐级定位数据，如 /data/items；留空则使用完整响应。"
            placeholder="/data/items"
          />
          <DtSelect
            :model-value="form.row_shape ?? 'auto'"
            label="响应数据布局"
            size="sm"
            :options="SHAPES"
            @update:model-value="setShape"
          >
            <template #label-extra>
              <DtHelpTip
                label="响应数据布局说明"
                text="按行解析时，数组中的每条记录各占一行；按列解析时，整个列表为一行，各项按顺序映射为列。"
              />
            </template>
          </DtSelect>
          <DtInput
            :model-value="form.time_pointer ?? ''"
            label="时间字段（可选）"
            size="sm"
            placeholder="/time"
            hint="相对当前行定位；留空则使用报告期起始时刻"
            @update:model-value="form.time_pointer = $event || null"
          />
          <DtSelect
            :model-value="form.time_window_mode ?? 'filter'"
            label="时间窗口处理"
            size="sm"
            :options="[...TIME_WINDOW_MODES]"
            @update:model-value="setWindowMode"
          />
          <DtCheckbox
            class="dt-form-grid__wide"
            :model-value="form.allow_missing_fields ?? true"
            label="允许单行缺省部分字段（缺失按空值处理，不中断整份报告）"
            @update:model-value="form.allow_missing_fields = $event"
          />
        </div>

        <div class="flex flex-col gap-3">
          <strong class="text-sm">映射字段（{{ columns.length }}）</strong>
          <ApiListMapping
            v-if="form.row_shape === 'single'"
            :columns="columns"
            @parsed="applySample"
          />
          <div
            v-for="column in columns"
            :key="column.id"
            class="dt-form-grid rounded border border-border-subtle p-3"
          >
            <DtInput v-model="column.name" label="字段名称" size="sm" />
            <DtInput v-model="column.key" label="字段编码" size="sm" />
            <DtInput
              v-model="column.pointer"
              label="字段位置（JSON Pointer）"
              size="sm"
              placeholder="/energy"
            />
            <DtSelect
              :model-value="column.data_type ?? 'number'"
              label="数据类型"
              size="sm"
              :options="TYPES"
              @update:model-value="setType(column, $event)"
            />
            <DtButton
              size="sm"
              variant="ghost"
              intent="danger"
              @click="columns = columns.filter((item) => item.id !== column.id)"
            >
              移除字段
            </DtButton>
          </div>
          <DtButton
            size="sm"
            variant="outline"
            icon="plus"
            :disabled="columns.length >= MAX_API_COLUMNS"
            @click="addColumn"
          >
            添加映射字段
          </DtButton>
        </div>
      </div>
      <template #footer>
        <DtButton size="sm" :disabled="isLoading || isProbing" @click="save">
          应用数据源
        </DtButton>
      </template>
    </DtModal>

    <ApiConnectionDialog
      v-model="isConnDialogOpen"
      :layer="isOpen ? 'confirm' : 'modal'"
      @changed="loadConnections"
    />
  </DtCard>
</template>
