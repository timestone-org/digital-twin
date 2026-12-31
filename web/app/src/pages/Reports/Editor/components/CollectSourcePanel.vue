<script setup lang="ts">
/** @fileoverview 采集实时与归档历史数据来源配置面板。 */
import { ref } from 'vue'
import {
  DtButton,
  DtCard,
  DtIconButton,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtTag,
} from '@dt/ui'
import type { CollectPoint, ReportDocument, ReportMetric } from '@dt/contracts'
import PointPickerDialog from '@/components/binding/PointPickerDialog.vue'
import { useFormDirty } from '@/composables/useFormDirty'
import { describeError } from '@/composables/useAsyncList'
import {
  COLLECT_AGGS,
  COLLECT_BUCKETS,
  COLLECT_MODES,
  MAX_COLLECT_POINTS,
  MAX_COLLECT_SOURCES,
  collectPointKeyFrom,
  collectSourceIsUsed,
  emptyCollectSource,
  metricsForCollectSource,
  validateCollectSource,
  type CollectPointItem,
  type CollectSource,
} from '../scripts/collectSourceForm'

/** 可编辑的采集点位配置项。 */
interface EditablePoint extends CollectPointItem {
  id: string
  archiveWarn?: boolean
}

const props = defineProps<{
  modelValue: CollectSource[]
  metrics: ReportMetric[]
  document: ReportDocument
  disabled: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: CollectSource[]]
  'create-metrics': [value: ReportMetric[]]
}>()

const isOpen = ref(false)
const isPickerOpen = ref(false)
const editing = ref<string | null>(null)
const form = ref<CollectSource>(emptyCollectSource())
const offsetText = ref('0')
const windowText = ref('')
const points = ref<EditablePoint[]>([])
const error = ref('')
const panelError = ref('')
let pointSeq = 0

const dirty = useFormDirty(
  [form, offsetText, windowText, points],
  () => isOpen.value,
)

/** 打开采集数据源配置弹窗。 @param source 原数据源配置 @param copy 是否按副本模式新建 */
function open(source?: CollectSource, copy = false): void {
  if (props.disabled) return
  if ((!source || copy) && props.modelValue.length >= MAX_COLLECT_SOURCES) {
    panelError.value = `最多只能配置 ${MAX_COLLECT_SOURCES} 个采集数据源`
    return
  }
  editing.value = source && !copy ? source.code : null
  const next: CollectSource = source
    ? { ...source, points: source.points.map((pt) => ({ ...pt })) }
    : emptyCollectSource()
  if (copy) {
    let suffix = 1
    let code = `${next.code.slice(0, 52)}_copy`
    while (props.modelValue.some((item) => item.code === code)) {
      suffix += 1
      code = `${next.code.slice(0, 52)}_copy${suffix}`
    }
    next.code = code
    next.name = `${next.name} 副本`
  }
  form.value = next
  offsetText.value = String(next.offset ?? 0)
  windowText.value = next.window ?? ''
  points.value = next.points.map((pt) => ({
    ...pt,
    id: `collect-pt-${++pointSeq}`,
  }))
  error.value = ''
  panelError.value = ''
  isOpen.value = true
}

/** 设置采集取数模式。 @param value 取数模式取值 */
function setMode(value: string): void {
  if (value === 'live' || value === 'archive') form.value.mode = value
}

/** 设置归档时间粒度。 @param value 时间粒度取值 */
function setBucket(value: string): void {
  if (
    value === 'raw' ||
    value === 'minute' ||
    value === 'hour' ||
    value === 'day' ||
    value === 'month'
  ) {
    form.value.bucket = value
  }
}

/** 设置归档聚合方式。 @param value 聚合方式取值 */
function setAgg(value: string): void {
  if (
    value === 'avg' ||
    value === 'min' ||
    value === 'max' ||
    value === 'last' ||
    value === 'first' ||
    value === 'sum' ||
    value === 'count' ||
    value === 'delta'
  ) {
    form.value.agg = value
  }
}

/** 添加选中的采集点位到当前来源。 @param picked 选中的采集点位 */
function onPickPoint(picked: CollectPoint): void {
  if (points.value.length >= MAX_COLLECT_POINTS) {
    error.value = `单个采集来源最多选择 ${MAX_COLLECT_POINTS} 个点位`
    return
  }
  if (points.value.some((item) => item.node_key === picked.node_key)) {
    error.value = `点位「${picked.name}」已在当前来源中`
    return
  }
  const existingKeys = new Set(points.value.map((item) => item.key))
  points.value = [
    ...points.value,
    {
      id: `collect-pt-${++pointSeq}`,
      node_key: picked.node_key,
      key: collectPointKeyFrom(picked, existingKeys),
      name: picked.name,
      unit: picked.unit,
      archiveWarn: !picked.archive_enabled,
    },
  ]
  error.value = ''
}

/** 移除指定标识的已选点位。 @param id 点位编辑项标识 */
function removePoint(id: string): void {
  points.value = points.value.filter((item) => item.id !== id)
}

/** 按当前弹窗表单字段构建待校验的采集数据源对象。 */
function buildDraftSource(): CollectSource {
  const isLive = form.value.mode === 'live'
  const trimmedOffset = offsetText.value.trim()
  if (!isLive && trimmedOffset !== '' && !/^-?\d+$/.test(trimmedOffset)) {
    throw new Error('报告期偏移须为 -120 到 120 的整数')
  }
  return {
    code: form.value.code.trim(),
    name: form.value.name.trim(),
    mode: form.value.mode ?? 'archive',
    bucket: form.value.bucket ?? 'hour',
    agg: form.value.agg ?? 'avg',
    offset: isLive || trimmedOffset === '' ? 0 : Number(trimmedOffset),
    window: !isLive ? windowText.value.trim() || null : null,
    points: points.value.map(({ node_key, key, name, unit }) => ({
      node_key,
      key: key.trim(),
      name: name.trim(),
      unit: unit?.trim() || null,
    })),
  }
}

/** 校验并保存当前采集数据源配置。 */
function save(): void {
  error.value = ''
  try {
    const next = buildDraftSource()
    validateCollectSource(next)
    if (
      editing.value === null &&
      props.modelValue.length >= MAX_COLLECT_SOURCES
    ) {
      throw new Error(`最多只能配置 ${MAX_COLLECT_SOURCES} 个采集数据源`)
    }
    if (
      props.modelValue.some(
        (item) => item.code === next.code && item.code !== editing.value,
      )
    ) {
      throw new Error('来源编码已存在，请使用其他编码')
    }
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

/** 根据采集来源点位批量生成报告指标。 @param source 目标采集数据源 */
function createMetrics(source: CollectSource): void {
  const created = metricsForCollectSource(source, props.metrics)
  panelError.value = created.length
    ? ''
    : `“${source.name}”的点位均已生成指标，或与现有指标重名。`
  if (created.length) emit('create-metrics', created)
}

/** 删除未被指标或正文引用的采集数据源。 @param source 待删除的数据源 */
function remove(source: CollectSource): void {
  panelError.value = ''
  if (collectSourceIsUsed(props.document, props.metrics, source.code)) {
    panelError.value = `“${source.name}”仍被指标或正文引用，请先移除引用再删除来源。`
    return
  }
  emit(
    'update:modelValue',
    props.modelValue.filter((item) => item.code !== source.code),
  )
}
</script>

<template>
  <DtCard title="采集数据（实时 / 归档）" icon="activity" padding="sm">
    <div class="flex flex-col gap-3">
      <p class="text-sm text-text-secondary">
        直接从数据采集模块的实时快照或归档历史取数，用于生成趋势图、对比柱状图、数据表和指标。
      </p>
      <DtNotice v-if="panelError" intent="warning">{{ panelError }}</DtNotice>
      <div
        v-for="source in modelValue"
        :key="source.code"
        class="flex flex-col gap-1 rounded border border-border-subtle p-2"
      >
        <div class="flex flex-wrap items-center gap-2">
          <strong class="min-w-0 flex-1 truncate text-sm">{{
            source.name
          }}</strong>
          <DtTag
            size="sm"
            :intent="source.mode === 'live' ? 'success' : 'info'"
          >
            {{ source.mode === 'live' ? '实时快照' : '归档历史' }}
          </DtTag>
        </div>
        <p class="text-xs text-text-secondary">
          {{ source.points.length }} 个点位
          <template v-if="source.mode !== 'live'">
            · {{ source.bucket ?? 'hour' }} / {{ source.agg ?? 'avg' }} ·
            {{ source.offset ? `偏移 ${source.offset} 期` : '本期' }}
          </template>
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
            :disabled="modelValue.length >= MAX_COLLECT_SOURCES"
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
            :label="`删除采集来源 ${source.name}`"
            @click="remove(source)"
          />
        </div>
      </div>
      <DtButton
        v-if="!disabled"
        size="sm"
        variant="outline"
        icon="plus"
        :disabled="modelValue.length >= MAX_COLLECT_SOURCES"
        @click="open()"
      >
        添加采集数据源
      </DtButton>
    </div>

    <DtModal
      v-model="isOpen"
      width="54rem"
      :dirty="dirty.isDirty.value"
      :title="editing ? '配置采集数据源' : '添加采集数据源'"
    >
      <div class="flex flex-col gap-4">
        <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
        <div class="dt-form-grid">
          <DtInput
            v-model="form.name"
            label="来源名称"
            size="sm"
            placeholder="例如 1#冷水机组运行参数"
          />
          <DtInput
            v-model="form.code"
            label="来源编码"
            size="sm"
            :disabled="editing !== null"
            hint="英文字母或下划线开头，最多 60 字符"
          />
          <DtSelect
            class="dt-form-grid__wide"
            :model-value="form.mode ?? 'archive'"
            label="取数模式"
            size="sm"
            :options="[...COLLECT_MODES]"
            @update:model-value="setMode"
          />
          <template v-if="form.mode !== 'live'">
            <DtSelect
              :model-value="form.bucket ?? 'hour'"
              label="归档时间粒度"
              size="sm"
              :options="[...COLLECT_BUCKETS]"
              @update:model-value="setBucket"
            />
            <DtSelect
              :model-value="form.agg ?? 'avg'"
              label="归档聚合方式"
              size="sm"
              :options="[...COLLECT_AGGS]"
              @update:model-value="setAgg"
            />
            <DtInput
              v-model="offsetText"
              label="报告期偏移"
              size="sm"
              hint="0 表示本期，-1 表示上期"
            />
            <DtInput
              v-model="windowText"
              label="取数窗口（可选）"
              size="sm"
              placeholder="留空为整个报告期，如 24h、7d"
            />
          </template>
          <DtNotice v-else class="dt-form-grid__wide" intent="info">
            实时快照直接读取采集端当前最新值，适合生成即时状态对比柱状图、快照表格与实时指标；若采集源离线会自动标注陈旧。
          </DtNotice>
        </div>

        <div class="flex flex-col gap-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <strong class="text-sm">
              已选采集点位（{{ points.length }} / {{ MAX_COLLECT_POINTS }}）
            </strong>
            <DtButton
              size="sm"
              variant="outline"
              icon="plus"
              :disabled="points.length >= MAX_COLLECT_POINTS"
              @click="isPickerOpen = true"
            >
              选择采集点位
            </DtButton>
          </div>
          <DtNotice v-if="!points.length" intent="info">
            点击“选择采集点位”从采集目录中挑选一个或多个点位。
          </DtNotice>
          <div
            v-for="pt in points"
            :key="pt.id"
            class="dt-form-grid rounded border border-border-subtle p-3"
          >
            <DtInput v-model="pt.name" label="展示名称" size="sm" />
            <DtInput v-model="pt.key" label="字段编码" size="sm" />
            <DtInput
              :model-value="pt.unit ?? ''"
              label="单位（可选）"
              size="sm"
              @update:model-value="pt.unit = $event || null"
            />
            <div class="flex items-end justify-between gap-2">
              <span
                class="min-w-0 truncate font-mono text-xs text-text-secondary"
                :title="pt.node_key"
              >
                {{ pt.node_key }}
              </span>
              <DtIconButton
                size="sm"
                variant="ghost"
                intent="danger"
                icon="trash"
                :label="`移除点位 ${pt.name}`"
                @click="removePoint(pt.id)"
              />
            </div>
            <DtNotice
              v-if="pt.archiveWarn && form.mode !== 'live'"
              class="dt-form-grid__wide"
              intent="warning"
            >
              该点位尚未开启归档，归档历史查询将无数据；请前往采集管理开启归档或改用“实时快照”模式。
            </DtNotice>
          </div>
        </div>
      </div>

      <template #footer>
        <DtButton variant="ghost" intent="neutral" @click="isOpen = false">
          取消
        </DtButton>
        <DtButton @click="save">应用采集数据源</DtButton>
      </template>
    </DtModal>

    <PointPickerDialog
      v-model="isPickerOpen"
      field-key="collect_source"
      label="为报告采集来源挑选点位"
      layer="confirm"
      @pick="onPickPoint"
    />
  </DtCard>
</template>
