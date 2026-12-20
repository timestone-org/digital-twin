<script setup lang="ts">
/** @fileoverview 摆位配置表单，支持排流、铺满、绝对定位、九宫锚点与周长贴边五种方式。 */
import {
  TWIN_2D_PLACEMENT_KINDS,
  normalizePlacement,
  optionalLen,
  sanitizeCssValue,
} from '@dt/twin2d'
import type {
  Twin2dAnchor9,
  Twin2dInset,
  Twin2dLen,
  Twin2dPerimAt,
  Twin2dPlacement,
  Twin2dPlacementKind,
} from '@dt/twin2d'
import { DtButton, DtInput, DtNumberInput, DtSelect } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { TWIN_2D_UNIT_RANGE } from '../../scripts/inspectorFields'

const props = defineProps<{ modelValue: Twin2dPlacement }>()

const emit = defineEmits<{
  'update:modelValue': [Twin2dPlacement]
  blur: []
}>()

/** 绝对定位摆位配置。 */
type AbsAt = Extract<Twin2dPlacement, { kind: 'abs' }>
/** 九宫锚点摆位配置。 */
type AnchorAt = Extract<Twin2dPlacement, { kind: 'anchor' }>
/** 铺满父级摆位配置。 */
type FillAt = Extract<Twin2dPlacement, { kind: 'fill' }>
/** 绝对定位四边键名。 */
type AbsEdge = 'top' | 'right' | 'bottom' | 'left'

const NO_OFFSET = '0' // 默认无偏移值

// 摆位方式显示文案
const KIND_LABELS: Readonly<Record<Twin2dPlacementKind, string>> = {
  flow: '参与排流',
  fill: '铺满父级',
  abs: '绝对定位',
  anchor: '九宫锚点',
  perim: '周长贴边',
}

// 摆位方式下拉选项
const KIND_OPTIONS = TWIN_2D_PLACEMENT_KINDS.map((value) => ({
  value,
  label: KIND_LABELS[value],
}))

// 四向内缩输入项定义
const INSET_CELLS = [
  { key: 'i0', label: '上内缩' },
  { key: 'i1', label: '右内缩' },
  { key: 'i2', label: '下内缩' },
  { key: 'i3', label: '左内缩' },
] as const

// 绝对定位四边输入项定义
const ABS_CELLS = [
  { key: 'top', label: '上' },
  { key: 'right', label: '右' },
  { key: 'bottom', label: '下' },
  { key: 'left', label: '左' },
] as const satisfies readonly { key: AbsEdge; label: string }[]

// 九宫锚点网格顺序定义
const ANCHOR_CELLS = [
  'tl',
  't',
  'tr',
  'l',
  'c',
  'r',
  'bl',
  'b',
  'br',
] as const satisfies readonly Twin2dAnchor9[]

// 九宫锚点方位显示文案
const ANCHOR_LABELS: Readonly<Record<Twin2dAnchor9, string>> = {
  tl: '左上',
  t: '上',
  tr: '右上',
  l: '左',
  c: '居中',
  r: '右',
  bl: '左下',
  b: '下',
  br: '右下',
}

const drafts = ref<Record<string, string>>({})

const focused = ref(false)

const fillAt = computed<FillAt | null>(() => {
  const at = props.modelValue
  return at.kind === 'fill' ? at : null
})

const absAt = computed<AbsAt | null>(() => {
  const at = props.modelValue
  return at.kind === 'abs' ? at : null
})

const anchorAt = computed<AnchorAt | null>(() => {
  const at = props.modelValue
  return at.kind === 'anchor' ? at : null
})

const perimAt = computed<Twin2dPerimAt | null>(() => {
  const at = props.modelValue
  return at.kind === 'perim' ? at : null
})

/**
 * 将长度值格式化为输入文本。
 * @param len 长度值
 */
function lenText(len: Twin2dLen): string {
  return typeof len === 'number' ? String(len) : len
}

/**
 * 将可选边距长度格式化为输入文本。
 * @param len 边距长度值
 */
function edgeText(len: Twin2dLen | null): string {
  return len === null ? '' : lenText(len)
}

/**
 * 生成当前摆位方式对应的全部输入文本。
 * @param at 摆位配置
 */
function textOf(at: Twin2dPlacement): Record<string, string> {
  if (at.kind === 'fill') {
    return {
      i0: lenText(at.inset[0]),
      i1: lenText(at.inset[1]),
      i2: lenText(at.inset[2]),
      i3: lenText(at.inset[3]),
    }
  }
  if (at.kind !== 'abs') return {}
  return {
    top: edgeText(at.top),
    right: edgeText(at.right),
    bottom: edgeText(at.bottom),
    left: edgeText(at.left),
    tx: at.tx,
    ty: at.ty,
  }
}

/** 按当前摆位配置同步输入草稿。 */
function seed(): void {
  drafts.value = textOf(props.modelValue)
}

watch(
  () => props.modelValue,
  () => {
    if (!focused.value) seed()
  },
  { immediate: true },
)

/**
 * 更新指定输入项的草稿文本。
 * @param key 输入项键名
 * @param text 输入文本
 */
function setDraft(key: string, text: string): void {
  drafts.value = { ...drafts.value, [key]: text }
}

/** 标记控件进入聚焦编辑状态。 */
function onFocusIn(): void {
  focused.value = true
}

/** 结束聚焦编辑状态并触发失焦事件。 */
function onFocusOut(): void {
  focused.value = false
  seed()
  emit('blur')
}

/**
 * 切换摆位方式。
 * @param next 目标摆位方式
 */
function writeKind(next: string): void {
  const kind = TWIN_2D_PLACEMENT_KINDS.find((item) => item === next)
  if (kind === undefined || kind === props.modelValue.kind) return
  emit('update:modelValue', normalizePlacement({ kind }))
}

/**
 * 生成更新指定方向后的四向内缩配置。
 * @param inset 原四向内缩配置
 * @param index 目标方向索引
 * @param value 新长度值
 */
function insetWith(
  inset: Twin2dInset,
  index: number,
  value: Twin2dLen,
): Twin2dInset {
  return [
    index === 0 ? value : inset[0],
    index === 1 ? value : inset[1],
    index === 2 ? value : inset[2],
    index === 3 ? value : inset[3],
  ]
}

/**
 * 更新铺满模式下的单侧内缩。
 * @param index 目标方向索引
 * @param raw 输入文本
 */
function onInset(index: number, raw: string): void {
  setDraft(INSET_CELLS[index]?.key ?? '', raw)
  const at = fillAt.value
  const len = optionalLen(raw)
  if (at === null || len === null) return
  emit('update:modelValue', {
    kind: 'fill',
    inset: insetWith(at.inset, index, len),
  })
}

/**
 * 更新绝对定位模式下的单边距离。
 * @param edge 目标边键名
 * @param raw 输入文本
 */
function onAbsEdge(edge: AbsEdge, raw: string): void {
  setDraft(edge, raw)
  const at = absAt.value
  const len = optionalLen(raw)
  if (at === null || (len === null && raw.trim() !== '')) return
  emit('update:modelValue', {
    ...at,
    top: edge === 'top' ? len : at.top,
    right: edge === 'right' ? len : at.right,
    bottom: edge === 'bottom' ? len : at.bottom,
    left: edge === 'left' ? len : at.left,
  })
}

/**
 * 更新绝对定位模式下的自身偏移量。
 * @param axis 偏移轴名称
 * @param raw 输入文本
 */
function onOffset(axis: 'tx' | 'ty', raw: string): void {
  const clean = sanitizeCssValue(raw, NO_OFFSET)
  setDraft(axis, raw)
  const at = absAt.value
  if (at === null) return
  emit('update:modelValue', {
    ...at,
    tx: axis === 'tx' ? clean : at.tx,
    ty: axis === 'ty' ? clean : at.ty,
  })
}

/**
 * 更新九宫锚点摆位字段。
 * @param patch 待更新的锚点字段
 */
function writeAnchor(patch: Partial<AnchorAt>): void {
  const at = anchorAt.value
  if (at !== null) emit('update:modelValue', { ...at, ...patch })
}

/**
 * 更新周长贴边摆位字段。
 * @param patch 待更新的周长贴边字段
 */
function writePerim(patch: Partial<Twin2dPerimAt>): void {
  const at = perimAt.value
  if (at !== null) emit('update:modelValue', { ...at, ...patch })
}
</script>

<template>
  <div class="flex flex-col gap-2" @focusin="onFocusIn" @focusout="onFocusOut">
    <DtSelect
      :model-value="modelValue.kind"
      :options="KIND_OPTIONS"
      label="摆位"
      size="sm"
      data-test="placement-kind"
      @update:model-value="writeKind"
    />

    <p
      v-if="modelValue.kind === 'flow'"
      class="text-xs text-text-disabled"
      data-test="placement-flow-hint"
    >
      留在父级的排流里，位置由父级的排布决定。
    </p>

    <div v-if="fillAt !== null" class="grid grid-cols-2 gap-1.5">
      <DtInput
        v-for="(cell, index) in INSET_CELLS"
        :key="cell.key"
        :model-value="drafts[cell.key] ?? ''"
        :label="cell.label"
        :data-test="`placement-inset-${cell.key}`"
        placeholder="8 / 10% / 1em"
        size="sm"
        @update:model-value="onInset(index, $event)"
      />
    </div>

    <div v-if="absAt !== null" class="grid grid-cols-2 gap-1.5">
      <DtInput
        v-for="cell in ABS_CELLS"
        :key="cell.key"
        :model-value="drafts[cell.key] ?? ''"
        :label="cell.label"
        :data-test="`placement-abs-${cell.key}`"
        placeholder="留空时不设置此边"
        size="sm"
        @update:model-value="onAbsEdge(cell.key, $event)"
      />
      <DtInput
        :model-value="drafts.tx ?? ''"
        label="自身横移"
        data-test="placement-tx"
        placeholder="-50%"
        size="sm"
        @update:model-value="onOffset('tx', $event)"
      />
      <DtInput
        :model-value="drafts.ty ?? ''"
        label="自身纵移"
        data-test="placement-ty"
        placeholder="-50%"
        size="sm"
        @update:model-value="onOffset('ty', $event)"
      />
    </div>

    <div v-if="anchorAt !== null" class="flex flex-col gap-1.5">
      <div class="grid grid-cols-3 gap-1" role="group" aria-label="锚点">
        <DtButton
          v-for="anchor in ANCHOR_CELLS"
          :key="anchor"
          size="sm"
          :pressed="anchorAt.anchor === anchor"
          :aria-label="ANCHOR_LABELS[anchor]"
          :title="ANCHOR_LABELS[anchor]"
          :data-test="`placement-anchor-${anchor}`"
          @click="writeAnchor({ anchor })"
        >
          {{ ANCHOR_LABELS[anchor] }}
        </DtButton>
      </div>
      <div class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          :model-value="anchorAt.dx"
          label="横向微调"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="placement-anchor-dx"
          @update:model-value="writeAnchor({ dx: $event ?? 0 })"
        />
        <DtNumberInput
          :model-value="anchorAt.dy"
          label="纵向微调"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="placement-anchor-dy"
          @update:model-value="writeAnchor({ dy: $event ?? 0 })"
        />
      </div>
    </div>

    <div v-if="perimAt !== null" class="grid grid-cols-2 gap-1.5">
      <DtNumberInput
        :model-value="perimAt.t"
        :range="TWIN_2D_UNIT_RANGE"
        label="周长位置"
        size="sm"
        :steppers="false"
        data-test="placement-perim-t"
        @update:model-value="writePerim({ t: $event ?? 0 })"
      />
      <DtNumberInput
        :model-value="perimAt.gap"
        label="外推间隙"
        unit="px"
        size="sm"
        :steppers="false"
        data-test="placement-perim-gap"
        @update:model-value="writePerim({ gap: $event ?? 0 })"
      />
      <DtNumberInput
        :model-value="perimAt.dx"
        label="横向微调"
        unit="px"
        size="sm"
        :steppers="false"
        data-test="placement-perim-dx"
        @update:model-value="writePerim({ dx: $event ?? 0 })"
      />
      <DtNumberInput
        :model-value="perimAt.dy"
        label="纵向微调"
        unit="px"
        size="sm"
        :steppers="false"
        data-test="placement-perim-dy"
        @update:model-value="writePerim({ dy: $event ?? 0 })"
      />
    </div>
  </div>
</template>
