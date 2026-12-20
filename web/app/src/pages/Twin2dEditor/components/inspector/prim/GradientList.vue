<script setup lang="ts">
/**
 * @fileoverview 矢量图元局部渐变列表编辑组件，支持增删渐变定义、切换类型以及编辑坐标和色标。
 */
import { TWIN_2D_GRADIENT_KINDS } from '@dt/twin2d'
import type {
  Twin2dGradient,
  Twin2dGradientKind,
  Twin2dGradientStop,
} from '@dt/twin2d'
import { DtButton, DtNumberInput, DtSelect, DtIconButton } from '@dt/ui'

import { TWIN_2D_UNIT_RANGE } from '../../../scripts/inspectorFields'
import { freshTwin2dId } from '../../../scripts/nodeOps'
import ColorField from '../../fields/ColorField.vue'

const props = defineProps<{
  modelValue: readonly Twin2dGradient[]
  usedId?: string
  hint?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [readonly Twin2dGradient[]]
  blur: []
}>()

const ROW_PREFIX = 'grad' // 渐变标识前缀
const STOP_PREFIX = 'stop' // 色标标识前缀
const INHERITED_COLOR = 'currentColor' // 默认继承前景色
const FADE_COLOR = 'transparent' // 默认结束透明色
const AXIS_RANGE = { step: 0.05 } // 渐变坐标步长配置

// 渐变类型中文标签
const KIND_LABELS: Readonly<Record<Twin2dGradientKind, string>> = {
  linear: '线性',
  radial: '径向',
}

// 渐变类型下拉选项
const KIND_OPTIONS = TWIN_2D_GRADIENT_KINDS.map((value) => ({
  value,
  label: KIND_LABELS[value],
}))

// 线性渐变坐标字段配置
const LINEAR_CELLS = [
  { key: 'x1', label: '起点 X' },
  { key: 'y1', label: '起点 Y' },
  { key: 'x2', label: '终点 X' },
  { key: 'y2', label: '终点 Y' },
] as const

// 径向渐变坐标字段配置
const RADIAL_CELLS = [
  { key: 'cx', label: '圆心 X' },
  { key: 'cy', label: '圆心 Y' },
  { key: 'r', label: '半径' },
  { key: 'fx', label: '焦点 X' },
  { key: 'fy', label: '焦点 Y' },
] as const

/**
 * 发出更新后的渐变列表。
 * @param next 新的渐变列表
 */
function write(next: readonly Twin2dGradient[]): void {
  emit('update:modelValue', next)
}

/**
 * 替换指定标识的渐变配置。
 * @param next 新的渐变项
 */
function writeRow(next: Twin2dGradient): void {
  write(props.modelValue.map((row) => (row.id === next.id ? next : row)))
}

/**
 * 创建默认的双色标列表。
 * @param id 所属渐变标识
 */
function blankStops(id: string): Twin2dGradientStop[] {
  return [
    { id: `${id}-a`, color: INHERITED_COLOR, at: 0 },
    { id: `${id}-b`, color: FADE_COLOR, at: 1 },
  ]
}

/**
 * 创建指定类型的默认渐变定义。
 * @param kind 渐变类型
 * @param id 渐变标识
 * @param stops 色标列表
 */
function blankGradient(
  kind: Twin2dGradientKind,
  id: string,
  stops: readonly Twin2dGradientStop[],
): Twin2dGradient {
  if (kind === 'radial') {
    return { kind, id, cx: 0.5, cy: 0.5, r: 0.5, fx: 0.5, fy: 0.5, stops }
  }
  return { kind, id, x1: 0, y1: 0, x2: 1, y2: 0, stops }
}

/** 新增一条默认线性渐变。 */
function addRow(): void {
  const taken = new Set(props.modelValue.map((row) => row.id))
  const id = freshTwin2dId(ROW_PREFIX, taken)
  write([...props.modelValue, blankGradient('linear', id, blankStops(id))])
}

/**
 * 删除指定标识的渐变。
 * @param id 渐变标识
 */
function removeRow(id: string): void {
  write(props.modelValue.filter((row) => row.id !== id))
}

/**
 * 切换渐变类型并保留原有色标。
 * @param row 目标渐变项
 * @param next 新的渐变类型值
 */
function writeKind(row: Twin2dGradient, next: string): void {
  const kind = TWIN_2D_GRADIENT_KINDS.find((item) => item === next)
  if (kind === undefined || kind === row.kind) return
  writeRow(blankGradient(kind, row.id, row.stops))
}

/**
 * 更新线性渐变的指定坐标值。
 * @param row 目标渐变项
 * @param key 坐标字段名
 * @param value 新的坐标数值
 */
function writeLinear(
  row: Twin2dGradient,
  key: (typeof LINEAR_CELLS)[number]['key'],
  value: number,
): void {
  if (row.kind === 'linear') writeRow({ ...row, [key]: value })
}

/**
 * 更新径向渐变的指定坐标值。
 * @param row 目标渐变项
 * @param key 坐标字段名
 * @param value 新的坐标数值
 */
function writeRadial(
  row: Twin2dGradient,
  key: (typeof RADIAL_CELLS)[number]['key'],
  value: number,
): void {
  if (row.kind === 'radial') writeRow({ ...row, [key]: value })
}

/**
 * 更新指定渐变的色标列表。
 * @param row 目标渐变项
 * @param stops 新的色标列表
 */
function writeStops(
  row: Twin2dGradient,
  stops: readonly Twin2dGradientStop[],
): void {
  writeRow({ ...row, stops })
}

/**
 * 更新指定色标的部分字段。
 * @param row 目标渐变项
 * @param stopId 色标标识
 * @param patch 需要更新的字段
 */
function patchStop(
  row: Twin2dGradient,
  stopId: string,
  patch: Partial<Twin2dGradientStop>,
): void {
  writeStops(
    row,
    row.stops.map((stop) =>
      stop.id === stopId ? { ...stop, ...patch } : stop,
    ),
  )
}

/**
 * 为指定渐变新增一个默认色标。
 * @param row 目标渐变项
 */
function addStop(row: Twin2dGradient): void {
  const taken = new Set(row.stops.map((stop) => stop.id))
  writeStops(row, [
    ...row.stops,
    { id: freshTwin2dId(STOP_PREFIX, taken), color: INHERITED_COLOR, at: 1 },
  ])
}

/**
 * 从指定渐变中删除色标。
 * @param row 目标渐变项
 * @param stopId 色标标识
 */
function removeStop(row: Twin2dGradient, stopId: string): void {
  writeStops(
    row,
    row.stops.filter((stop) => stop.id !== stopId),
  )
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <p
      v-if="modelValue.length === 0 && hint"
      class="text-xs text-text-disabled"
    >
      {{ hint }}
    </p>

    <div
      v-for="row in modelValue"
      :key="row.id"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`grad-row-${row.id}`"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          {{ row.id }}
          <template v-if="row.id === usedId">· 当前填充正在引用此渐变</template>
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除渐变"
          title="删除渐变"
          :data-test="`grad-remove-${row.id}`"
          @click="removeRow(row.id)"
        />
      </div>

      <DtSelect
        :model-value="row.kind"
        :options="KIND_OPTIONS"
        label="渐变"
        size="sm"
        :data-test="`grad-kind-${row.id}`"
        @update:model-value="writeKind(row, $event)"
      />

      <div v-if="row.kind === 'linear'" class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          v-for="cell in LINEAR_CELLS"
          :key="cell.key"
          :model-value="row[cell.key]"
          :range="AXIS_RANGE"
          :label="cell.label"
          size="sm"
          :steppers="false"
          :data-test="`grad-${cell.key}-${row.id}`"
          @update:model-value="writeLinear(row, cell.key, $event ?? 0)"
        />
      </div>

      <div v-if="row.kind === 'radial'" class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          v-for="cell in RADIAL_CELLS"
          :key="cell.key"
          :model-value="row[cell.key]"
          :range="AXIS_RANGE"
          :label="cell.label"
          size="sm"
          :steppers="false"
          :data-test="`grad-${cell.key}-${row.id}`"
          @update:model-value="writeRadial(row, cell.key, $event ?? 0)"
        />
      </div>

      <div
        v-for="stop in row.stops"
        :key="stop.id"
        class="flex items-end gap-1"
        :data-test="`grad-stop-${stop.id}`"
      >
        <ColorField
          class="min-w-0 flex-1"
          :model-value="stop.color"
          :fallback="INHERITED_COLOR"
          label="色标"
          @update:model-value="patchStop(row, stop.id, { color: $event })"
        />
        <DtNumberInput
          class="w-20 shrink-0"
          :model-value="stop.at"
          :range="TWIN_2D_UNIT_RANGE"
          label="位置"
          size="sm"
          :steppers="false"
          :data-test="`grad-at-${stop.id}`"
          @update:model-value="patchStop(row, stop.id, { at: $event ?? 0 })"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除色标"
          title="删除色标"
          :data-test="`grad-stop-remove-${stop.id}`"
          @click="removeStop(row, stop.id)"
        />
      </div>

      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        :data-test="`grad-stop-add-${row.id}`"
        icon="plus"
        label="添加色标"
        @click="addStop(row)"
      />
    </div>

    <DtButton
      size="sm"
      variant="soft"
      intent="neutral"
      icon="plus"
      block
      data-test="grad-add"
      @click="addRow"
    >
      新增一条渐变
    </DtButton>
  </div>
</template>
