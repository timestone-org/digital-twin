<script setup lang="ts">
/** @fileoverview 图表与表格的数据来源、列顺序与多源序列配置（台账/采集/第三方 API 统一选用）。 */
import { computed, watch } from 'vue'
import { DtButton, DtCheckbox, DtIconButton, DtInput, DtSelect } from '@dt/ui'
import {
  PERIOD_OFFSETS,
  X_AXES,
  hasOwnPeriodSource,
  moveKey,
  type NodeForm,
  type SeriesRow,
} from '../scripts/nodeForm'
import type { SourceColumn, SourceOption } from '../scripts/useReportSources'

const props = defineProps<{
  form: NodeForm
  sources: SourceOption[]
  columnsOf: (source: string) => SourceColumn[]
  labelOf: (source: string) => string
  makeId: () => string
}>()
const emit = defineEmits<{
  patch: [value: Partial<NodeForm>]
  need: [source: string]
}>()

const isTable = computed(() => props.form.kind === 'dsTable')
const columns = computed(() => props.columnsOf(props.form.source))
const columnNameByKey = computed(
  () => new Map(columns.value.map((col) => [col.key, col.name])),
)
const numberOptions = computed(() =>
  columns.value
    .filter((column) => column.dataType === 'number')
    .map((column) => ({ value: column.key, label: column.name })),
)
const categoryOptions = computed(() =>
  columns.value.map((column) => ({ value: column.key, label: column.name })),
)
const isOwnPeriod = computed(() => hasOwnPeriodSource(props.form.source))
const isSingleSeriesPie = computed(
  () => props.form.kind === 'pie' && props.form.xAxis === 'category',
)
const canMixSources = computed(
  () => !isTable.value && props.form.xAxis !== 'category',
)

// 监听来源列表及已选来源变化并请求对应列定义
watch(
  () => [
    props.sources.length,
    props.form.source,
    ...props.form.series.map((row) => row.table),
  ],
  () => {
    const wanted = [
      props.form.source,
      ...props.form.series.map((row) => row.table),
    ]
    for (const source of new Set(wanted)) if (source) emit('need', source)
  },
  { immediate: true },
)

/** 切换主数据来源并重置字段与序列。 @param source 新来源标识 */
function changeSource(source: string): void {
  const first = props
    .columnsOf(source)
    .find((column) => column.dataType === 'number')
  emit('patch', {
    source,
    keys: [],
    categoryKey: '',
    series: first ? [row(source, first.key)] : [],
  })
}

/** 构造一条图表数据序列项。 @param table 来源标识 @param key 字段编码 @param offset 报告期偏移 */
function row(table: string, key: string, offset = 0): SeriesRow {
  return { id: props.makeId(), table, key, name: '', offset }
}

/** 切换表格列的勾选状态。 @param key 字段编码 @param checked 是否显示 */
function toggleKey(key: string, checked: boolean): void {
  emit('patch', {
    keys: checked
      ? [...props.form.keys, key]
      : props.form.keys.filter((item) => item !== key),
  })
}

/** 调整已选表格列的显示顺序。 @param index 当前列索引 @param delta 移动方向 */
function reorderKey(index: number, delta: -1 | 1): void {
  emit('patch', { keys: moveKey(props.form.keys, index, delta) })
}

/** 更新指定序列项的配置。 @param id 序列项标识 @param patch 局部更新字段 */
function updateRow(id: string, patch: Partial<SeriesRow>): void {
  emit('patch', {
    series: props.form.series.map((item) =>
      item.id === id ? { ...item, ...patch } : item,
    ),
  })
}

/** 切换序列项的数据来源并重置其字段。 @param item 目标序列项 @param nextTable 新来源标识 */
function changeRowSource(item: SeriesRow, nextTable: string): void {
  const first = props
    .columnsOf(nextTable)
    .find((col) => col.dataType === 'number')
  updateRow(item.id, {
    table: nextTable,
    key: first?.key ?? '',
    offset: hasOwnPeriodSource(nextTable) ? 0 : item.offset,
  })
}

/** 追加一条图表数据序列项。 */
function addRow(): void {
  const used = new Set(
    props.form.series
      .filter((item) => item.table === props.form.source)
      .map((item) => item.key),
  )
  const next =
    numberOptions.value.find((option) => !used.has(option.value)) ??
    numberOptions.value[0]
  emit('patch', {
    series: [...props.form.series, row(props.form.source, next?.value ?? '')],
  })
}

/** 获取指定序列项可选的数值字段。 @param item 目标序列项 */
function rowOptions(item: SeriesRow) {
  return props
    .columnsOf(item.table)
    .filter((column) => column.dataType === 'number')
    .map((column) => ({ value: column.key, label: column.name }))
}

/** 切换图表横轴类型。 @param value 横轴类型取值 */
function changeAxis(value: string): void {
  const axis = X_AXES.find((option) => option.value === value)?.value
  if (!axis) return
  const nextSeries =
    axis === 'category' && props.form.kind === 'pie'
      ? props.form.series.slice(0, 1)
      : props.form.series
  emit('patch', { xAxis: axis, series: nextSeries })
}

/** 获取指定序列项可选的报告期偏移选项。 @param item 目标序列项 */
function periodOptions(item: SeriesRow) {
  const value = String(item.offset)
  return PERIOD_OFFSETS.some((option) => option.value === value)
    ? PERIOD_OFFSETS
    : [...PERIOD_OFFSETS, { value, label: `偏移 ${value} 期` }]
}

watch(numberOptions, (options) => {
  const first = options[0]
  if (isTable.value || props.form.series.length || !first) return
  emit('patch', { series: [row(props.form.source, first.value)] })
})

/** 移除指定标识的序列项。 @param id 序列项标识 */
function removeRow(id: string): void {
  emit('patch', { series: props.form.series.filter((item) => item.id !== id) })
}
</script>

<template>
  <DtSelect
    :model-value="props.form.source"
    class="dt-form-grid__wide"
    label="数据来源"
    size="sm"
    :options="props.sources"
    hint="采集实时/归档、第三方 HTTP 接口与台账均可直接选用"
    @update:model-value="changeSource"
  />
  <template v-if="props.form.source">
    <div v-if="isTable" class="dt-form-grid__wide flex flex-col gap-2">
      <p class="text-sm text-text-secondary">勾选要显示的列</p>
      <div class="flex flex-wrap gap-x-4 gap-y-1">
        <DtCheckbox
          v-for="column in columns"
          :key="column.key"
          :model-value="props.form.keys.includes(column.key)"
          :label="column.name"
          @update:model-value="toggleKey(column.key, $event)"
        />
      </div>
      <div
        v-if="props.form.keys.length > 1"
        class="flex flex-col gap-1 rounded border border-border-subtle p-2"
      >
        <span class="text-xs text-text-secondary">列显示顺序（从左到右）</span>
        <div class="flex flex-wrap gap-1.5">
          <span
            v-for="(key, idx) in props.form.keys"
            :key="key"
            class="inline-flex items-center gap-1 rounded border border-border-subtle bg-surface-base px-2 py-0.5 text-xs"
          >
            <span>{{ columnNameByKey.get(key) ?? key }}</span>
            <DtIconButton
              size="sm"
              variant="ghost"
              icon="chevron-left"
              :label="`左移列 ${key}`"
              :disabled="idx === 0"
              @click="reorderKey(idx, -1)"
            />
            <DtIconButton
              size="sm"
              variant="ghost"
              icon="chevron-right"
              :label="`右移列 ${key}`"
              :disabled="idx === props.form.keys.length - 1"
              @click="reorderKey(idx, 1)"
            />
          </span>
        </div>
      </div>
    </div>
    <template v-else>
      <DtSelect
        :model-value="props.form.xAxis"
        label="横轴"
        size="sm"
        :options="X_AXES"
        :hint="
          isOwnPeriod
            ? '趋势选「按时间」，实时快照对比或列表型接口选「按数据字段」'
            : '趋势用「按时间」，多字段对比用「按数据字段」'
        "
        @update:model-value="changeAxis"
      />
      <DtSelect
        v-if="props.form.xAxis === 'category'"
        :model-value="props.form.categoryKey"
        label="分类字段"
        size="sm"
        :options="categoryOptions"
        hint="同一分类的多行按下方「聚合」合并"
        @update:model-value="emit('patch', { categoryKey: $event })"
      />
      <div class="dt-form-grid__wide flex flex-col gap-2">
        <p class="text-sm text-text-secondary">
          {{
            props.form.xAxis === 'field'
              ? '数据项（每项对应一根柱 / 一块扇区，支持跨来源组合）'
              : '数据序列（每条对应一根折线 / 一组柱，时间轴支持跨来源对比）'
          }}
        </p>
        <div
          v-for="item in props.form.series"
          :key="item.id"
          class="flex flex-wrap items-end gap-2 rounded border border-border-subtle p-2"
        >
          <DtSelect
            v-if="canMixSources"
            class="min-w-44 flex-1"
            :model-value="item.table"
            label="来源"
            size="sm"
            :options="props.sources"
            @update:model-value="changeRowSource(item, $event)"
          />
          <DtSelect
            class="min-w-40 flex-1"
            :model-value="item.key"
            :label="canMixSources ? '字段' : props.labelOf(item.table)"
            size="sm"
            :options="rowOptions(item)"
            @update:model-value="updateRow(item.id, { key: $event })"
          />
          <DtInput
            class="w-32"
            :model-value="item.name"
            label="图例名称"
            size="sm"
            placeholder="缺省用字段名"
            @update:model-value="updateRow(item.id, { name: $event })"
          />
          <DtSelect
            v-if="!hasOwnPeriodSource(item.table)"
            class="w-36"
            :model-value="String(item.offset)"
            label="报告期"
            size="sm"
            :options="periodOptions(item)"
            @update:model-value="updateRow(item.id, { offset: Number($event) })"
          />
          <DtIconButton
            icon="trash"
            label="移除这一项"
            :disabled="props.form.series.length <= 1"
            @click="removeRow(item.id)"
          />
        </div>
        <DtButton
          size="sm"
          variant="outline"
          icon="plus"
          :disabled="
            !props.sources.length ||
            (isSingleSeriesPie && props.form.series.length >= 1)
          "
          @click="addRow"
        >
          添加{{ props.form.xAxis === 'field' ? '数据项' : '序列' }}
        </DtButton>
        <p v-if="!numberOptions.length" class="text-sm text-text-secondary">
          主来源暂无数值字段；若使用其他来源可在序列行单独切换来源。
        </p>
      </div>
    </template>
  </template>
</template>
