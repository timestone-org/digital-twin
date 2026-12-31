<script setup lang="ts">
/** @fileoverview 标注检查器，用于配置标注类型、几何位置、标签排版、描边填充与层序。 */
import type { FontValue } from '@dt/contracts'
import {
  TWIN_2D_MARK_ALIGN_H,
  TWIN_2D_MARK_ALIGN_V,
  TWIN_2D_MARK_KINDS,
  TWIN_2D_MARK_LABEL_POSITIONS,
  TWIN_2D_MARK_Z_ORDERS,
} from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dMark,
  Twin2dMarkAlignH,
  Twin2dMarkAlignV,
  Twin2dMarkKind,
  Twin2dMarkLabelPos,
  Twin2dMarkZOrder,
} from '@dt/twin2d'
import { DtInput, DtNumberInput, DtSegmented, DtSelect, DtSwitch } from '@dt/ui'
import { computed } from 'vue'

import {
  TWIN_2D_PX_RANGE,
  TWIN_2D_UNIT_RANGE,
  enumOptions,
  fieldsChanged,
  twin2dFontWith,
  twin2dSameFont,
} from '../../scripts/inspectorFields'
import { updateMark } from '../../scripts/markOps'
import ColorField from '../fields/ColorField.vue'

const props = defineProps<{
  /** 当前选中的标注。 */
  mark: Twin2dMark
  /** 标注所属的完整配置。 */
  config: Twin2dConfig
}>()

const emit = defineEmits<{
  /** 提交一次性配置变更。 */
  change: [config: Twin2dConfig]
  /** 提交可合并的连续配置变更。 */
  merge: [config: Twin2dConfig, key: string]
  /** 结束当前连续输入合并段。 */
  endMerge: []
}>()

/** 标注几何字段键名。 */
type GeomKey = 'x' | 'y' | 'w' | 'h' | 'x2' | 'y2'

// 标注类型显示文案
const KIND_LABELS: Readonly<Record<Twin2dMarkKind, string>> = {
  rect: '辅助框',
  line: '辅助线',
  text: '文字',
}

// 标签位置显示文案
const LABEL_POS_LABELS: Readonly<Record<Twin2dMarkLabelPos, string>> = {
  inside: '框内',
  top: '上方',
  bottom: '下方',
}

// 横向对齐显示文案
const ALIGN_H_LABELS: Readonly<Record<Twin2dMarkAlignH, string>> = {
  left: '左',
  center: '中',
  right: '右',
}

// 纵向对齐显示文案
const ALIGN_V_LABELS: Readonly<Record<Twin2dMarkAlignV, string>> = {
  top: '上',
  middle: '中',
  bottom: '下',
}

// 层序显示文案
const Z_ORDER_LABELS: Readonly<Record<Twin2dMarkZOrder, string>> = {
  below: '节点之下',
  above: '节点之上',
}

// 几何字段显示文案
const GEOM_LABELS: Readonly<Record<GeomKey, string>> = {
  x: '起点 X',
  y: '起点 Y',
  w: '宽',
  h: '高',
  x2: '终点 X',
  y2: '终点 Y',
}

// 标注类型选项
const KIND_OPTIONS = enumOptions(TWIN_2D_MARK_KINDS, KIND_LABELS)
// 标签位置选项
const LABEL_POS_OPTIONS = enumOptions(
  TWIN_2D_MARK_LABEL_POSITIONS,
  LABEL_POS_LABELS,
)
// 横向对齐选项
const ALIGN_H_OPTIONS = enumOptions(TWIN_2D_MARK_ALIGN_H, ALIGN_H_LABELS)
// 纵向对齐选项
const ALIGN_V_OPTIONS = enumOptions(TWIN_2D_MARK_ALIGN_V, ALIGN_V_LABELS)
// 层序选项
const Z_ORDER_OPTIONS = enumOptions(TWIN_2D_MARK_Z_ORDERS, Z_ORDER_LABELS)

// 字重下拉选项
const WEIGHT_OPTIONS = [
  { value: '', label: '跟随' },
  { value: '400', label: '常规' },
  { value: '500', label: '中等' },
  { value: '600', label: '半粗' },
  { value: '700', label: '加粗' },
]

const SIZE_RANGE = { min: 1, step: 1 } // 宽高最小值与步长
const STROKE_WIDTH_RANGE = { min: 0, max: 40, step: 0.5 } // 描边线宽取值范围
const FONT_SIZE_RANGE = { min: 6, max: 200, step: 1 } // 字号取值范围
const SPACING_RANGE = { min: -10, max: 40, step: 0.1 } // 字距取值范围

const LINE_GEOM: readonly GeomKey[] = ['x', 'y', 'x2', 'y2'] // 辅助线几何字段列表
const BOX_GEOM: readonly GeomKey[] = ['x', 'y', 'w', 'h'] // 框类与文字标注几何字段列表

const isLine = computed(() => props.mark.kind === 'line')
const isText = computed(() => props.mark.kind === 'text')
const geomKeys = computed(() => (isLine.value ? LINE_GEOM : BOX_GEOM))

const geom = computed<Readonly<Record<GeomKey, number>>>(() => ({
  x: props.mark.x,
  y: props.mark.y,
  w: props.mark.w,
  h: props.mark.h,
  x2: props.mark.x2,
  y2: props.mark.y2,
}))

const alignsUsed = computed(() => props.mark.labelPos === 'inside')

/**
 * 判断补丁是否包含与当前标注不同的字段。
 * @param patch 待更新的标注字段
 */
function changed(patch: Partial<Omit<Twin2dMark, 'id'>>): boolean {
  return fieldsChanged({ ...props.mark }, { ...patch })
}

/**
 * 生成应用标注补丁后的完整配置。
 * @param patch 待更新的标注字段
 */
function patched(patch: Partial<Omit<Twin2dMark, 'id'>>): Twin2dConfig {
  return updateMark(props.config, props.mark.id, patch)
}

/**
 * 提交一次性标注配置变更。
 * @param patch 待更新的标注字段
 */
function write(patch: Partial<Omit<Twin2dMark, 'id'>>): void {
  if (changed(patch)) emit('change', patched(patch))
}

/**
 * 提交可合并的连续标注配置变更。
 * @param patch 待更新的标注字段
 * @param field 变更字段标识
 */
function writeMerged(
  patch: Partial<Omit<Twin2dMark, 'id'>>,
  field: string,
): void {
  if (changed(patch)) {
    emit('merge', patched(patch), `mark:${props.mark.id}:${field}`)
  }
}

/** 结束当前连续输入合并段。 */
function endMerge(): void {
  emit('endMerge')
}

/**
 * 切换标注类型。
 * @param next 目标标注类型
 */
function writeKind(next: string): void {
  const kind = TWIN_2D_MARK_KINDS.find((item) => item === next)
  if (kind === undefined || kind === props.mark.kind) return
  const mark = props.mark
  const degenerate = mark.x2 === mark.x && mark.y2 === mark.y
  if (kind !== 'line' || !degenerate) return write({ kind })
  write({ kind, x2: mark.x + mark.w, y2: mark.y })
}

/**
 * 更新指定几何字段取值。
 * @param key 几何字段键名
 * @param next 新取值
 */
function writeGeom(key: GeomKey, next: number | undefined): void {
  const patch = { ...geom.value }
  patch[key] = next ?? 0
  writeMerged(patch, key)
}

/**
 * 更新标签字体中的单个属性。
 * @param key 字体属性键名
 * @param value 新属性取值
 */
function writeFont<K extends keyof FontValue>(
  key: K,
  value: FontValue[K],
): void {
  const font = twin2dFontWith(props.mark.font, key, value)
  if (twin2dSameFont(font, props.mark.font)) return
  writeMerged({ font }, `font.${key}`)
}

/**
 * 更新标签位置。
 * @param next 目标标签位置
 */
function writeLabelPos(next: string): void {
  const found = TWIN_2D_MARK_LABEL_POSITIONS.find((item) => item === next)
  if (found !== undefined) write({ labelPos: found })
}

/**
 * 更新标签横向对齐方式。
 * @param next 目标对齐方式
 */
function writeAlignH(next: string): void {
  const found = TWIN_2D_MARK_ALIGN_H.find((item) => item === next)
  if (found !== undefined) write({ labelAlignH: found })
}

/**
 * 更新标签纵向对齐方式。
 * @param next 目标对齐方式
 */
function writeAlignV(next: string): void {
  const found = TWIN_2D_MARK_ALIGN_V.find((item) => item === next)
  if (found !== undefined) write({ labelAlignV: found })
}

/**
 * 更新标注相对节点层的层序。
 * @param next 目标层序
 */
function writeZOrder(next: string): void {
  const found = TWIN_2D_MARK_Z_ORDERS.find((item) => item === next)
  if (found !== undefined) write({ zOrder: found })
}

/**
 * 更新标签字重。
 * @param raw 下拉选中的字重文本
 */
function writeWeight(raw: string): void {
  writeFont('weight', raw === '' ? undefined : Number(raw))
}
</script>

<template>
  <div
    class="flex flex-col gap-4"
    data-test="mark-inspector"
    @focusout="endMerge"
  >
    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">类型</h3>
      <DtSegmented
        :model-value="mark.kind"
        :options="KIND_OPTIONS"
        aria-label="标注类型"
        block
        data-test="mark-kind"
        @update:model-value="writeKind"
      />
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">几何</h3>
      <div class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          v-for="key in geomKeys"
          :key="key"
          :model-value="geom[key]"
          :label="GEOM_LABELS[key]"
          :range="key === 'w' || key === 'h' ? SIZE_RANGE : TWIN_2D_PX_RANGE"
          unit="px"
          size="sm"
          :steppers="false"
          :data-test="`mark-geom-${key}`"
          @update:model-value="writeGeom(key, $event)"
        />
      </div>
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">标签</h3>
      <DtInput
        :model-value="mark.text"
        label="文字"
        placeholder="留空 = 不画标签"
        size="sm"
        data-test="mark-text"
        @update:model-value="writeMerged({ text: $event }, 'text')"
      />
      <DtSegmented
        :model-value="mark.labelPos"
        :options="LABEL_POS_OPTIONS"
        aria-label="标签位置"
        block
        data-test="mark-label-pos"
        @update:model-value="writeLabelPos"
      />
      <div v-if="alignsUsed" class="grid grid-cols-2 gap-1.5">
        <DtSegmented
          :model-value="mark.labelAlignH"
          :options="ALIGN_H_OPTIONS"
          aria-label="标签横向对齐"
          block
          data-test="mark-align-h"
          @update:model-value="writeAlignH"
        />
        <DtSegmented
          :model-value="mark.labelAlignV"
          :options="ALIGN_V_OPTIONS"
          aria-label="标签纵向对齐"
          block
          data-test="mark-align-v"
          @update:model-value="writeAlignV"
        />
      </div>
      <p v-else class="text-xs text-text-disabled" data-test="mark-align-hint">
        两条对齐只在标签落在框内时参与排版。
      </p>
      <div class="grid grid-cols-2 gap-1.5">
        <DtInput
          :model-value="mark.font.family ?? ''"
          label="字体"
          placeholder="跟随主题"
          size="sm"
          data-test="mark-font-family"
          @update:model-value="writeFont('family', $event)"
        />
        <DtNumberInput
          :model-value="mark.font.size"
          :range="FONT_SIZE_RANGE"
          label="字号"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="mark-font-size"
          @update:model-value="writeFont('size', $event)"
        />
        <DtSelect
          :model-value="String(mark.font.weight ?? '')"
          :options="WEIGHT_OPTIONS"
          label="字重"
          size="sm"
          data-test="mark-font-weight"
          @update:model-value="writeWeight"
        />
        <DtNumberInput
          :model-value="mark.font.letterSpacing"
          :range="SPACING_RANGE"
          label="字距"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="mark-font-spacing"
          @update:model-value="writeFont('letterSpacing', $event)"
        />
      </div>
      <ColorField
        :model-value="mark.font.color ?? ''"
        label="文字颜色"
        hint="留空 = 跟随描边色"
        @update:model-value="writeFont('color', $event)"
        @blur="endMerge"
      />
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">描边与填充</h3>
      <ColorField
        :model-value="mark.stroke"
        label="描边色"
        :hint="isText ? '文字标注拿它给标签兜底' : '留空 = 跟随强调色'"
        @update:model-value="writeMerged({ stroke: $event }, 'stroke')"
        @blur="endMerge"
      />
      <ColorField
        v-if="mark.kind === 'rect'"
        :model-value="mark.fill"
        label="填充色"
        hint="留空 = 空心框"
        @update:model-value="writeMerged({ fill: $event }, 'fill')"
        @blur="endMerge"
      />
      <template v-if="!isText">
        <DtNumberInput
          :model-value="mark.strokeWidth"
          :range="STROKE_WIDTH_RANGE"
          label="线宽"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="mark-stroke-width"
          @update:model-value="writeMerged({ strokeWidth: $event ?? 0 }, 'sw')"
        />
        <DtSwitch
          :model-value="mark.strokeDash"
          label="虚线"
          size="sm"
          data-test="mark-stroke-dash"
          @update:model-value="write({ strokeDash: $event })"
        />
        <DtSwitch
          :model-value="mark.nonScalingStroke"
          label="描边不随舞台缩放"
          size="sm"
          data-test="mark-non-scaling"
          @update:model-value="write({ nonScalingStroke: $event })"
        />
      </template>
      <DtNumberInput
        :model-value="mark.opacity"
        :range="TWIN_2D_UNIT_RANGE"
        label="不透明度"
        size="sm"
        :steppers="false"
        data-test="mark-opacity"
        @update:model-value="writeMerged({ opacity: $event ?? 1 }, 'opacity')"
      />
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">层序</h3>
      <DtSegmented
        :model-value="mark.zOrder"
        :options="Z_ORDER_OPTIONS"
        aria-label="相对节点层"
        block
        data-test="mark-z-order"
        @update:model-value="writeZOrder"
      />
      <p class="text-xs text-text-disabled">
        标注可显示在节点层上方或下方。同一层内的显示顺序可通过层级操作调整。
      </p>
    </section>
  </div>
</template>
