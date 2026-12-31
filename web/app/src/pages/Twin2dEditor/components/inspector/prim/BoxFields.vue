<script setup lang="ts">
/**
 * @fileoverview 盒图元属性编辑面板，提供填充、边框、圆角、排布、基础属性及
 * 阴影、背板模糊、裁剪和光标配置能力。
 */
import {
  TWIN_2D_ALIGNS,
  TWIN_2D_CURSORS,
  TWIN_2D_FLOWS,
  TWIN_2D_JUSTIFIES,
} from '@dt/twin2d'
import type {
  Twin2dAlign,
  Twin2dBoxPrim,
  Twin2dCursor,
  Twin2dFlow,
  Twin2dJustify,
  Twin2dLayout,
  Twin2dPad,
  Twin2dPrimBase,
  Twin2dSlot,
} from '@dt/twin2d'
import { DtCheckbox, DtDisclosure, DtNumberInput, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import { enumOptions } from '../../../scripts/inspectorFields'
import FillList from '../../fields/FillList.vue'
import ShadowList from '../../fields/ShadowList.vue'
import BorderField from './BorderField.vue'
import PrimBaseFields from './PrimBaseFields.vue'
import RadiusField from './RadiusField.vue'

const props = defineProps<{
  modelValue: Twin2dBoxPrim
  slots?: readonly Twin2dSlot[]
}>()

// 未传入槽位时的默认空列表
const NO_SLOTS: readonly Twin2dSlot[] = Object.freeze([])
const availableSlots = computed<readonly Twin2dSlot[]>(
  () => props.slots ?? NO_SLOTS,
)

const emit = defineEmits<{
  'update:modelValue': [Twin2dBoxPrim]
  blur: []
}>()

// 间距与模糊非负输入范围
const NON_NEG = { min: 0, step: 1 }

// 填充不透明时的背板模糊提示
const BLUR_HINT = '要这一层填充透得出东西，模糊才看得见'

// 四向内边距输入项配置
const PAD_CELLS = [
  { key: 0, label: '上内边距' },
  { key: 1, label: '右内边距' },
  { key: 2, label: '下内边距' },
  { key: 3, label: '左内边距' },
] as const

// 排流方式标签映射
const FLOW_LABELS: Readonly<Record<Twin2dFlow, string>> = {
  row: '横排',
  col: '竖排',
  none: '不排（各自定位）',
}

// 交叉轴对齐标签映射
const ALIGN_LABELS: Readonly<Record<Twin2dAlign, string>> = {
  start: '起始',
  center: '居中',
  end: '末尾',
  baseline: '基线',
  stretch: '拉满',
}

// 主轴分布标签映射
const JUSTIFY_LABELS: Readonly<Record<Twin2dJustify, string>> = {
  start: '起始',
  center: '居中',
  end: '末尾',
  between: '两端对齐',
  around: '均分留白',
}

// 光标样式标签映射
const CURSOR_LABELS: Readonly<Record<Twin2dCursor, string>> = {
  default: '默认',
  help: '问号',
  pointer: '手型',
}

// 排流方式下拉选项
const FLOW_OPTIONS = enumOptions(TWIN_2D_FLOWS, FLOW_LABELS)
// 交叉轴对齐下拉选项
const ALIGN_OPTIONS = enumOptions(TWIN_2D_ALIGNS, ALIGN_LABELS)
// 主轴分布下拉选项
const JUSTIFY_OPTIONS = enumOptions(TWIN_2D_JUSTIFIES, JUSTIFY_LABELS)
// 光标样式下拉选项
const CURSOR_OPTIONS = enumOptions(TWIN_2D_CURSORS, CURSOR_LABELS)

const layout = computed(() => props.modelValue.layout)

/** 是否存在不透明填充层。 */
const opaque = computed(() =>
  props.modelValue.fills.some((fill) => fill.opacity >= 1),
)

/**
 * 向外发送更新后的盒图元。
 * @param patch 要更新的盒图元字段
 */
function write(patch: Partial<Twin2dBoxPrim>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 更新图元基础属性字段。
 * @param base 新的基础属性对象
 */
function writeBase(base: Twin2dPrimBase): void {
  emit('update:modelValue', { ...props.modelValue, ...base })
}

/**
 * 更新容器排布配置。
 * @param patch 要更新的排布字段
 */
function writeLayout(patch: Partial<Twin2dLayout>): void {
  write({ layout: { ...layout.value, ...patch } })
}

/**
 * 切换容器排流方向。
 * @param next 目标排流取值
 */
function writeFlow(next: string): void {
  const flow = TWIN_2D_FLOWS.find((item) => item === next)
  if (flow !== undefined) writeLayout({ flow })
}

/**
 * 切换交叉轴对齐方式。
 * @param next 目标对齐取值
 */
function writeAlign(next: string): void {
  const align = TWIN_2D_ALIGNS.find((item) => item === next)
  if (align !== undefined) writeLayout({ align })
}

/**
 * 切换主轴分布方式。
 * @param next 目标分布取值
 */
function writeJustify(next: string): void {
  const justify = TWIN_2D_JUSTIFIES.find((item) => item === next)
  if (justify !== undefined) writeLayout({ justify })
}

/**
 * 切换容器光标样式。
 * @param next 目标光标取值
 */
function writeCursor(next: string): void {
  const cursor = TWIN_2D_CURSORS.find((item) => item === next)
  if (cursor !== undefined) write({ cursor })
}

/**
 * 更新指定方向的内边距数值。
 * @param seat 内边距方向索引
 * @param value 新的内边距数值
 */
function writePad(seat: number, value: number): void {
  const pad = layout.value.pad
  const next: Twin2dPad = [
    seat === 0 ? value : pad[0],
    seat === 1 ? value : pad[1],
    seat === 2 ? value : pad[2],
    seat === 3 ? value : pad[3],
  ]
  writeLayout({ pad: next })
}
</script>

<template>
  <div class="flex flex-col gap-3" @focusout="emit('blur')">
    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">填充</h4>
      <FillList
        :model-value="modelValue.fills"
        hint="未设置填充层时，背景透明。"
        data-test="box-fills"
        @update:model-value="write({ fills: $event })"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <BorderField
        :model-value="modelValue.border"
        @update:model-value="write({ border: $event })"
      />
      <RadiusField
        :model-value="modelValue.radius"
        @update:model-value="write({ radius: $event })"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">排布</h4>
      <div class="grid grid-cols-2 gap-1.5">
        <DtSelect
          :model-value="layout.flow"
          :options="FLOW_OPTIONS"
          label="排流"
          size="sm"
          data-test="box-flow"
          @update:model-value="writeFlow"
        />
        <DtNumberInput
          :model-value="layout.gap"
          :range="NON_NEG"
          label="间距"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="box-gap"
          @update:model-value="writeLayout({ gap: $event ?? 0 })"
        />
        <DtSelect
          :model-value="layout.align"
          :options="ALIGN_OPTIONS"
          label="交叉轴对齐"
          size="sm"
          data-test="box-align"
          @update:model-value="writeAlign"
        />
        <DtSelect
          :model-value="layout.justify"
          :options="JUSTIFY_OPTIONS"
          label="主轴分布"
          size="sm"
          data-test="box-justify"
          @update:model-value="writeJustify"
        />
      </div>
      <DtCheckbox
        :model-value="layout.wrap"
        label="放不下时换行"
        data-test="box-wrap"
        @update:model-value="writeLayout({ wrap: $event })"
      />
      <div class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          v-for="cell in PAD_CELLS"
          :key="cell.key"
          :model-value="layout.pad[cell.key]"
          :range="NON_NEG"
          :label="cell.label"
          unit="px"
          size="sm"
          :steppers="false"
          :data-test="`box-pad-${cell.key}`"
          @update:model-value="writePad(cell.key, $event ?? 0)"
        />
      </div>
    </section>

    <PrimBaseFields
      :model-value="modelValue"
      :slots="availableSlots"
      @update:model-value="writeBase"
    />

    <DtDisclosure
      title="阴影与容器高级选项"
      :default-open="false"
      data-test="box-advanced"
    >
      <section class="flex flex-col gap-1.5">
        <h4 class="text-xs font-medium text-text-secondary">阴影</h4>
        <ShadowList
          :model-value="modelValue.shadows"
          hint="未设置阴影层时，不显示阴影。"
          data-test="box-shadows"
          @update:model-value="write({ shadows: $event })"
        />
      </section>

      <section class="flex flex-col gap-1.5">
        <h4 class="text-xs font-medium text-text-secondary">其它</h4>
        <DtNumberInput
          :model-value="modelValue.backdropBlur"
          :range="NON_NEG"
          label="背板模糊"
          unit="px"
          size="sm"
          :steppers="false"
          :hint="opaque && modelValue.backdropBlur > 0 ? BLUR_HINT : ''"
          data-test="box-blur"
          @update:model-value="write({ backdropBlur: $event ?? 0 })"
        />
        <DtCheckbox
          :model-value="modelValue.clip"
          label="裁剪超出容器的内容"
          data-test="box-clip"
          @update:model-value="write({ clip: $event })"
        />
        <DtSelect
          :model-value="modelValue.cursor"
          :options="CURSOR_OPTIONS"
          label="光标"
          size="sm"
          data-test="box-cursor"
          @update:model-value="writeCursor"
        />
      </section>
    </DtDisclosure>
  </div>
</template>
