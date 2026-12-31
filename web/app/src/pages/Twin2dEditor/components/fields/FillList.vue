<script setup lang="ts">
/**
 * @fileoverview 多层填充列表编辑器，支持纯色、线性渐变、径向渐变、条纹与图片五类填充及层序调整。
 */
import { TWIN_2D_BACKGROUND_FITS, TWIN_2D_FILL_KINDS } from '@dt/twin2d'
import type {
  Twin2dBackgroundFit,
  Twin2dFill,
  Twin2dFillKind,
  Twin2dGradientStop,
} from '@dt/twin2d'
import {
  DtButton,
  DtInput,
  DtNumberInput,
  DtSelect,
  DtIconButton,
} from '@dt/ui'

import { TWIN_2D_UNIT_RANGE } from '../../scripts/inspectorFields'
import { freshTwin2dId, orderList } from '../../scripts/nodeOps'
import ColorField from './ColorField.vue'

const props = defineProps<{
  modelValue: readonly Twin2dFill[]
  /** 空态那一行的说明；不给就只显示一个新增键。 */
  hint?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [readonly Twin2dFill[]]
  blur: []
}>()

/** 线性渐变填充类型。 */
type LinearFill = Extract<Twin2dFill, { kind: 'linear' }>
/** 径向渐变填充类型。 */
type RadialFill = Extract<Twin2dFill, { kind: 'radial' }>
/** 条纹填充类型。 */
type RepeatFill = Extract<Twin2dFill, { kind: 'repeat' }>
/** 图片填充类型。 */
type ImageFill = Extract<Twin2dFill, { kind: 'image' }>
/** 纯色填充类型。 */
type SolidFill = Extract<Twin2dFill, { kind: 'solid' }>

const ROW_PREFIX = 'fill' // 填充层 id 前缀
const STOP_PREFIX = 'stop' // 渐变色标 id 前缀

const INHERITED_COLOR = 'currentColor' // 默认继承前景色
const FADE_COLOR = 'transparent' // 渐变默认透明色标

const REF_REQUIRED = '必填：没有引用的图片层会在存盘时被整层丢掉' // 图片层缺少引用提示

const ANGLE_RANGE = { min: 0, max: 360, step: 15 } // 角度输入范围（度）
const PX_RANGE = { min: 0.5, step: 1 } // 像素尺寸输入范围

// 填充类型名称映射
const KIND_LABELS: Readonly<Record<Twin2dFillKind, string>> = {
  solid: '纯色',
  linear: '线性渐变',
  radial: '径向渐变',
  repeat: '条纹',
  image: '图片',
}

// 图片铺法名称映射
const FIT_LABELS: Readonly<Record<Twin2dBackgroundFit, string>> = {
  cover: '铺满裁切',
  contain: '完整放入',
  stretch: '拉伸',
  tile: '平铺',
}

// 填充类型下拉选项
const KIND_OPTIONS = TWIN_2D_FILL_KINDS.map((value) => ({
  value,
  label: KIND_LABELS[value],
}))

// 图片铺法下拉选项
const FIT_OPTIONS = TWIN_2D_BACKGROUND_FITS.map((value) => ({
  value,
  label: FIT_LABELS[value],
}))

/**
 * 向上发出更新后的填充列表。
 * @param next 新填充列表
 */
function write(next: readonly Twin2dFill[]): void {
  emit('update:modelValue', next)
}

/**
 * 按 id 查找填充层。
 * @param id 填充层 id
 */
function rowOf(id: string): Twin2dFill | undefined {
  return props.modelValue.find((row) => row.id === id)
}

/**
 * 替换指定 id 对应的填充层。
 * @param next 更新后的填充层
 */
function writeFill(next: Twin2dFill): void {
  write(props.modelValue.map((row) => (row.id === next.id ? next : row)))
}

/**
 * 生成渐变填充的默认双色标。
 * @param id 填充层 id
 */
function blankStops(id: string): Twin2dGradientStop[] {
  return [
    { id: `${id}-a`, color: INHERITED_COLOR, at: 0 },
    { id: `${id}-b`, color: FADE_COLOR, at: 1 },
  ]
}

/**
 * 按类型生成默认填充层配置。
 * @param kind 填充类型
 * @param id 填充层 id
 * @param opacity 不透明度
 */
function blankFill(
  kind: Twin2dFillKind,
  id: string,
  opacity: number,
): Twin2dFill {
  switch (kind) {
    case 'linear':
      return { kind, id, angle: 180, stops: blankStops(id), opacity }
    case 'radial':
      return {
        kind,
        id,
        cx: 0.5,
        cy: 0.5,
        r: 0.5,
        stops: blankStops(id),
        opacity,
      }
    case 'repeat':
      return {
        kind,
        id,
        angle: 45,
        color: INHERITED_COLOR,
        width: 1,
        gap: 4,
        opacity,
      }
    case 'image':
      return { kind, id, ref: '', fit: 'cover', opacity }
    default:
      return { kind: 'solid', id, color: INHERITED_COLOR, opacity }
  }
}

/** 新增一层默认纯色填充。 */
function addRow(): void {
  const taken = new Set(props.modelValue.map((row) => row.id))
  const id = freshTwin2dId(ROW_PREFIX, taken)
  write([...props.modelValue, blankFill('solid', id, 1)])
}

/**
 * 删除指定填充层。
 * @param id 填充层 id
 */
function removeRow(id: string): void {
  write(props.modelValue.filter((row) => row.id !== id))
}

/**
 * 上移或下移指定填充层。
 * @param id 填充层 id
 * @param up 是否向上一层移动
 */
function moveRow(id: string, up: boolean): void {
  write(orderList(props.modelValue, [id], up ? 'backward' : 'forward'))
}

/**
 * 切换指定填充层的绘制类型。
 * @param id 填充层 id
 * @param next 目标填充类型字符串
 */
function writeKind(id: string, next: string): void {
  const kind = TWIN_2D_FILL_KINDS.find((item) => item === next)
  const row = rowOf(id)
  if (kind === undefined || row === undefined || row.kind === kind) return
  writeFill(blankFill(kind, id, row.opacity))
}

/**
 * 更新指定填充层的不透明度。
 * @param id 填充层 id
 * @param opacity 不透明度值
 */
function patchOpacity(id: string, opacity: number): void {
  const row = rowOf(id)
  if (row !== undefined) writeFill({ ...row, opacity })
}

/**
 * 局部更新纯色填充层属性。
 * @param id 填充层 id
 * @param patch 要更新的字段
 */
function patchSolid(id: string, patch: Partial<SolidFill>): void {
  const row = rowOf(id)
  if (row?.kind === 'solid') writeFill({ ...row, ...patch })
}

/**
 * 局部更新线性渐变填充层属性。
 * @param id 填充层 id
 * @param patch 要更新的字段
 */
function patchLinear(id: string, patch: Partial<LinearFill>): void {
  const row = rowOf(id)
  if (row?.kind === 'linear') writeFill({ ...row, ...patch })
}

/**
 * 局部更新径向渐变填充层属性。
 * @param id 填充层 id
 * @param patch 要更新的字段
 */
function patchRadial(id: string, patch: Partial<RadialFill>): void {
  const row = rowOf(id)
  if (row?.kind === 'radial') writeFill({ ...row, ...patch })
}

/**
 * 局部更新条纹填充层属性。
 * @param id 填充层 id
 * @param patch 要更新的字段
 */
function patchRepeat(id: string, patch: Partial<RepeatFill>): void {
  const row = rowOf(id)
  if (row?.kind === 'repeat') writeFill({ ...row, ...patch })
}

/**
 * 局部更新图片填充层属性。
 * @param id 填充层 id
 * @param patch 要更新的字段
 */
function patchImage(id: string, patch: Partial<ImageFill>): void {
  const row = rowOf(id)
  if (row?.kind === 'image') writeFill({ ...row, ...patch })
}

/**
 * 更新渐变填充层的色标列表。
 * @param id 填充层 id
 * @param stops 新色标列表
 */
function writeStops(id: string, stops: readonly Twin2dGradientStop[]): void {
  const row = rowOf(id)
  if (row?.kind === 'linear') writeFill({ ...row, stops })
  if (row?.kind === 'radial') writeFill({ ...row, stops })
}

/**
 * 获取填充层的色标列表，非渐变填充返回空列表。
 * @param row 填充层对象
 */
function stopsOf(row: Twin2dFill): readonly Twin2dGradientStop[] {
  return row.kind === 'linear' || row.kind === 'radial' ? row.stops : []
}

/**
 * 局部更新指定渐变色标。
 * @param id 填充层 id
 * @param stopId 色标 id
 * @param patch 要更新的色标字段
 */
function patchStop(
  id: string,
  stopId: string,
  patch: Partial<Twin2dGradientStop>,
): void {
  const row = rowOf(id)
  if (row === undefined) return
  writeStops(
    id,
    stopsOf(row).map((stop) =>
      stop.id === stopId ? { ...stop, ...patch } : stop,
    ),
  )
}

/**
 * 为指定渐变填充层追加新色标。
 * @param id 填充层 id
 */
function addStop(id: string): void {
  const row = rowOf(id)
  if (row === undefined) return
  const stops = stopsOf(row)
  const taken = new Set(stops.map((stop) => stop.id))
  writeStops(id, [
    ...stops,
    { id: freshTwin2dId(STOP_PREFIX, taken), color: INHERITED_COLOR, at: 1 },
  ])
}

/**
 * 删除指定渐变填充层中的色标。
 * @param id 填充层 id
 * @param stopId 色标 id
 */
function removeStop(id: string, stopId: string): void {
  const row = rowOf(id)
  if (row === undefined) return
  writeStops(
    id,
    stopsOf(row).filter((stop) => stop.id !== stopId),
  )
}

/**
 * 更新图片填充层的铺放方式。
 * @param id 填充层 id
 * @param next 铺放方式字符串
 */
function writeFit(id: string, next: string): void {
  const fit = TWIN_2D_BACKGROUND_FITS.find((item) => item === next)
  if (fit !== undefined) patchImage(id, { fit })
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
      v-for="(row, index) in modelValue"
      :key="row.id"
      class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      :data-test="`fill-row-${row.id}`"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          第 {{ index + 1 }} 层
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-up"
          :disabled="index === 0"
          aria-label="上移这一层"
          title="上移这一层"
          :data-test="`fill-up-${row.id}`"
          @click="moveRow(row.id, true)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-down"
          :disabled="index === modelValue.length - 1"
          aria-label="下移这一层"
          title="下移这一层"
          :data-test="`fill-down-${row.id}`"
          @click="moveRow(row.id, false)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除这一层"
          title="删除这一层"
          :data-test="`fill-remove-${row.id}`"
          @click="removeRow(row.id)"
        />
      </div>

      <div class="grid grid-cols-2 gap-1.5">
        <DtSelect
          :model-value="row.kind"
          :options="KIND_OPTIONS"
          label="画法"
          size="sm"
          :data-test="`fill-kind-${row.id}`"
          @update:model-value="writeKind(row.id, $event)"
        />
        <DtNumberInput
          :model-value="row.opacity"
          :range="TWIN_2D_UNIT_RANGE"
          label="不透明度"
          size="sm"
          :steppers="false"
          :data-test="`fill-opacity-${row.id}`"
          @update:model-value="patchOpacity(row.id, $event ?? 1)"
        />
      </div>

      <ColorField
        v-if="row.kind === 'solid'"
        :model-value="row.color"
        :fallback="INHERITED_COLOR"
        label="颜色"
        @update:model-value="patchSolid(row.id, { color: $event })"
      />

      <DtNumberInput
        v-if="row.kind === 'linear'"
        :model-value="row.angle"
        :range="ANGLE_RANGE"
        label="角度"
        unit="°"
        size="sm"
        :steppers="false"
        :data-test="`fill-angle-${row.id}`"
        @update:model-value="patchLinear(row.id, { angle: $event ?? 0 })"
      />

      <div v-if="row.kind === 'radial'" class="grid grid-cols-3 gap-1.5">
        <DtNumberInput
          :model-value="row.cx"
          :range="TWIN_2D_UNIT_RANGE"
          label="圆心 X"
          size="sm"
          :steppers="false"
          :data-test="`fill-cx-${row.id}`"
          @update:model-value="patchRadial(row.id, { cx: $event ?? 0 })"
        />
        <DtNumberInput
          :model-value="row.cy"
          :range="TWIN_2D_UNIT_RANGE"
          label="圆心 Y"
          size="sm"
          :steppers="false"
          :data-test="`fill-cy-${row.id}`"
          @update:model-value="patchRadial(row.id, { cy: $event ?? 0 })"
        />
        <DtNumberInput
          :model-value="row.r"
          :range="TWIN_2D_UNIT_RANGE"
          label="半径"
          size="sm"
          :steppers="false"
          :data-test="`fill-r-${row.id}`"
          @update:model-value="patchRadial(row.id, { r: $event ?? 0 })"
        />
      </div>

      <div v-if="row.kind === 'repeat'" class="flex flex-col gap-1.5">
        <div class="grid grid-cols-3 gap-1.5">
          <DtNumberInput
            :model-value="row.angle"
            :range="ANGLE_RANGE"
            label="角度"
            unit="°"
            size="sm"
            :steppers="false"
            :data-test="`fill-repeat-angle-${row.id}`"
            @update:model-value="patchRepeat(row.id, { angle: $event ?? 0 })"
          />
          <DtNumberInput
            :model-value="row.width"
            :range="PX_RANGE"
            label="条宽"
            unit="px"
            size="sm"
            :steppers="false"
            :data-test="`fill-repeat-width-${row.id}`"
            @update:model-value="patchRepeat(row.id, { width: $event ?? 1 })"
          />
          <DtNumberInput
            :model-value="row.gap"
            :range="PX_RANGE"
            label="缝隙"
            unit="px"
            size="sm"
            :steppers="false"
            :data-test="`fill-repeat-gap-${row.id}`"
            @update:model-value="patchRepeat(row.id, { gap: $event ?? 1 })"
          />
        </div>
        <ColorField
          :model-value="row.color"
          :fallback="INHERITED_COLOR"
          label="条纹色"
          @update:model-value="patchRepeat(row.id, { color: $event })"
        />
      </div>

      <div v-if="row.kind === 'image'" class="grid grid-cols-2 gap-1.5">
        <DtInput
          :model-value="row.ref"
          label="素材引用"
          placeholder="asset:… 或 https://…"
          size="sm"
          :error="row.ref === '' ? REF_REQUIRED : ''"
          :data-test="`fill-ref-${row.id}`"
          @update:model-value="patchImage(row.id, { ref: $event })"
        />
        <DtSelect
          :model-value="row.fit"
          :options="FIT_OPTIONS"
          label="铺法"
          size="sm"
          :data-test="`fill-fit-${row.id}`"
          @update:model-value="writeFit(row.id, $event)"
        />
      </div>

      <div
        v-if="row.kind === 'linear' || row.kind === 'radial'"
        class="flex flex-col gap-1"
      >
        <div
          v-for="stop in row.stops"
          :key="stop.id"
          class="flex items-end gap-1"
          :data-test="`fill-stop-${stop.id}`"
        >
          <ColorField
            class="min-w-0 flex-1"
            :model-value="stop.color"
            :fallback="INHERITED_COLOR"
            label="色标"
            @update:model-value="patchStop(row.id, stop.id, { color: $event })"
          />
          <DtNumberInput
            class="w-24 shrink-0"
            :model-value="stop.at"
            :range="TWIN_2D_UNIT_RANGE"
            label="位置"
            size="sm"
            :steppers="false"
            :data-test="`fill-stop-at-${stop.id}`"
            @update:model-value="
              patchStop(row.id, stop.id, { at: $event ?? 0 })
            "
          />
          <DtButton
            size="xs"
            variant="ghost"
            intent="danger"
            icon="trash"
            aria-label="删除色标"
            title="删除色标"
            :data-test="`fill-stop-remove-${stop.id}`"
            @click="removeStop(row.id, stop.id)"
          />
        </div>
        <DtIconButton
          size="sm"
          variant="ghost"
          intent="neutral"
          :data-test="`fill-stop-add-${row.id}`"
          icon="plus"
          label="新增色标"
          @click="addStop(row.id)"
        />
      </div>
    </div>

    <DtButton
      size="sm"
      variant="soft"
      intent="neutral"
      icon="plus"
      block
      data-test="fill-add"
      @click="addRow"
    >
      新增一层填充
    </DtButton>
  </div>
</template>
