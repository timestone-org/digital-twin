<script setup lang="ts">
/**
 * @fileoverview 图标图元属性编辑表单，支持选择图标来源、配置手绘内容、设置颜色及基础图元属性。
 */
import {
  TWIN_2D_ICO_SRC_KINDS,
  TWIN_2D_SPRITE_IDS,
  isFixedColorSprite,
} from '@dt/twin2d'
import type {
  Twin2dDrawPart,
  Twin2dIcoPrim,
  Twin2dIcoSrc,
  Twin2dIcoSrcKind,
  Twin2dPrimBase,
  Twin2dSlot,
  Twin2dSpriteId,
} from '@dt/twin2d'
import { DtInput, DtNumberInput, DtSelect, ICONS, isIconName } from '@dt/ui'
import { computed } from 'vue'

import { enumOptions } from '../../../scripts/inspectorFields'
import ColorField from '../../fields/ColorField.vue'
import Twin2dAssetPicker from '../../fields/Twin2dAssetPicker.vue'
import DrawPartList from './DrawPartList.vue'
import IcoVisualGrid from './IcoVisualGrid.vue'
import PrimBaseFields from './PrimBaseFields.vue'

const props = defineProps<{
  modelValue: Twin2dIcoPrim
  slots?: readonly Twin2dSlot[]
}>()

const NO_SLOTS: readonly Twin2dSlot[] = Object.freeze([]) // 空数据槽列表默认常量
const availableSlots = computed<readonly Twin2dSlot[]>(
  () => props.slots ?? NO_SLOTS,
)

const emit = defineEmits<{
  'update:modelValue': [Twin2dIcoPrim]
  blur: []
}>()

const INHERITED_COLOR = 'currentColor' // 默认继承前景色
const DRAW_SPAN = 48 // 手绘默认画幅边长
const SPAN_RANGE = { min: 1, step: 4 } // 手绘画幅输入范围
const FIRST_SPRITE: Twin2dSpriteId = 'ico-vsl-tank' // 内置图标默认选项
const FIXED_COLOR = '当前多色图标使用内置配色，此处设置的颜色不生效。' // 固定色图标提示文案
const UNKNOWN_NAME = '这个名字不在图标表里，画出来会是一片空白' // 未登记图标名提示文案
const NEED_REF = '必填：没有引用的这一档会在存盘时落回「不画图标」' // 空素材引用提示文案

// 图标来源中文标签
const SRC_LABELS: Readonly<Record<Twin2dIcoSrcKind, string>> = {
  none: '不画图标',
  name: '注册图标名',
  sprite: '内置图标集',
  asset: '图标素材或图片网址',
  draw: '手绘',
}

// 内置图标中文标签
const SPRITE_LABELS: Readonly<Record<Twin2dSpriteId, string>> = {
  'ico-src-waste-heat': '余热回收',
  'ico-src-steam': '蒸汽锅炉',
  'ico-src-air-source': '空气能',
  'ico-src-solar': '太阳能',
  'ico-vsl-tank': '水箱',
  'ico-vsl-manifold': '分集水器',
  'ico-hx': '换热器',
  'ico-term-shower': '洗浴终端',
  'ico-term-radiator': '采暖终端',
  'ico-term-ac': '空调终端',
  'ico-tap': '水龙头',
}

const SRC_OPTIONS = enumOptions(TWIN_2D_ICO_SRC_KINDS, SRC_LABELS) // 图标来源下拉选项
const SPRITE_OPTIONS = enumOptions(TWIN_2D_SPRITE_IDS, SPRITE_LABELS) // 内置图标下拉选项
const ICON_NAMES: readonly string[] = Object.keys(ICONS) // 已注册图标名称列表

const src = computed(() => props.modelValue.src)

const iconName = computed(() =>
  src.value.kind === 'name' ? src.value.name : '',
)

const spriteId = computed<Twin2dSpriteId | null>(() =>
  src.value.kind === 'sprite' ? src.value.id : null,
)

const assetRef = computed(() =>
  src.value.kind === 'asset' ? src.value.ref : '',
)

const draw = computed(() => (src.value.kind === 'draw' ? src.value : null))

const nameOptions = computed(() => {
  const known = ICON_NAMES.map((value) => ({ value, label: value }))
  const at = iconName.value
  if (at === '' || isIconName(at)) return known
  return [...known, { value: at, label: `${at}（未登记）` }]
})

const nameError = computed(() =>
  iconName.value !== '' && !isIconName(iconName.value) ? UNKNOWN_NAME : '',
)

const colorLocked = computed(
  () => spriteId.value !== null && isFixedColorSprite(spriteId.value),
)

/**
 * 更新图标图元的部分属性。
 * @param patch 需要更新的字段
 */
function write(patch: Partial<Twin2dIcoPrim>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 更新图标图元的基础属性。
 * @param base 新的基础属性
 */
function writeBase(base: Twin2dPrimBase): void {
  emit('update:modelValue', { ...props.modelValue, ...base })
}

/**
 * 更新图标来源配置。
 * @param next 新的图标来源
 */
function writeSrc(next: Twin2dIcoSrc): void {
  write({ src: next })
}

/**
 * 根据来源类型创建默认来源配置。
 * @param kind 图标来源类型
 */
function blankSrc(kind: Twin2dIcoSrcKind): Twin2dIcoSrc {
  switch (kind) {
    case 'name':
      return { kind, name: '' }
    case 'sprite':
      return { kind, id: FIRST_SPRITE }
    case 'asset':
      return { kind, ref: '' }
    case 'draw':
      return { kind, viewBox: [DRAW_SPAN, DRAW_SPAN], parts: [] }
    default:
      return { kind: 'none' }
  }
}

/**
 * 切换图标来源类型。
 * @param next 目标来源类型值
 */
function writeKind(next: string): void {
  const kind = TWIN_2D_ICO_SRC_KINDS.find((item) => item === next)
  if (kind === undefined || kind === src.value.kind) return
  writeSrc(blankSrc(kind))
}

/**
 * 设置选中的内置图标标识。
 * @param next 内置图标标识
 */
function writeSprite(next: string): void {
  const id = TWIN_2D_SPRITE_IDS.find((item) => item === next)
  if (id !== undefined) writeSrc({ kind: 'sprite', id })
}

/**
 * 更新手绘图标画幅的宽或高。
 * @param axis 维度索引，0 表示宽，1 表示高
 * @param value 新的边长数值
 */
function writeSpan(axis: 0 | 1, value: number): void {
  const at = draw.value
  if (at === null) return
  const box: readonly [number, number] = [
    axis === 0 ? value : at.viewBox[0],
    axis === 1 ? value : at.viewBox[1],
  ]
  writeSrc({ ...at, viewBox: box })
}

/**
 * 更新手绘图标的绘制项列表。
 * @param parts 新的绘制项列表
 */
function writeParts(parts: readonly Twin2dDrawPart[]): void {
  const at = draw.value
  if (at !== null) writeSrc({ ...at, parts })
}
</script>

<template>
  <div class="flex flex-col gap-3" @focusout="emit('blur')">
    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">图标</h4>
      <DtSelect
        :model-value="src.kind"
        :options="SRC_OPTIONS"
        label="来源"
        size="sm"
        data-test="ico-kind"
        @update:model-value="writeKind"
      />

      <DtSelect
        v-if="src.kind === 'name'"
        :model-value="iconName"
        :options="nameOptions"
        label="图标名"
        size="sm"
        :error="nameError"
        :display="{ searchable: true, placeholder: '请选择图标' }"
        data-test="ico-name"
        @update:model-value="writeSrc({ kind: 'name', name: $event })"
      />
      <IcoVisualGrid
        v-if="src.kind === 'name'"
        mode="name"
        :model-value="iconName"
        @pick="writeSrc({ kind: 'name', name: $event })"
      />

      <DtSelect
        v-if="spriteId !== null"
        :model-value="spriteId"
        :options="SPRITE_OPTIONS"
        label="内置图标"
        size="sm"
        data-test="ico-sprite"
        @update:model-value="writeSprite"
      />
      <IcoVisualGrid
        v-if="spriteId !== null"
        mode="sprite"
        :model-value="spriteId"
        :sprite-labels="SPRITE_LABELS"
        @pick="writeSprite"
      />

      <DtInput
        v-if="src.kind === 'asset'"
        :model-value="assetRef"
        label="素材引用"
        placeholder="asset:… 或 https://…"
        size="sm"
        :error="assetRef === '' ? NEED_REF : ''"
        data-test="ico-asset"
        @update:model-value="writeSrc({ kind: 'asset', ref: $event })"
      />
      <Twin2dAssetPicker
        v-if="src.kind === 'asset'"
        :current="assetRef"
        kind="icon"
        @pick="writeSrc({ kind: 'asset', ref: $event })"
      />
    </section>

    <section v-if="draw !== null" class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">手绘</h4>
      <div class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          :model-value="draw.viewBox[0]"
          :range="SPAN_RANGE"
          label="画幅宽"
          size="sm"
          :steppers="false"
          data-test="ico-vb-w"
          @update:model-value="writeSpan(0, $event ?? DRAW_SPAN)"
        />
        <DtNumberInput
          :model-value="draw.viewBox[1]"
          :range="SPAN_RANGE"
          label="画幅高"
          size="sm"
          :steppers="false"
          data-test="ico-vb-h"
          @update:model-value="writeSpan(1, $event ?? DRAW_SPAN)"
        />
      </div>
      <DrawPartList
        :model-value="draw.parts"
        :span="draw.viewBox[0]"
        data-test="ico-parts"
        @update:model-value="writeParts"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">颜色</h4>
      <DtInput
        v-if="colorLocked"
        :model-value="modelValue.color"
        label="颜色"
        size="sm"
        disabled
        :hint="FIXED_COLOR"
        data-test="ico-color-locked"
      />
      <ColorField
        v-else
        :model-value="modelValue.color"
        :fallback="INHERITED_COLOR"
        label="颜色"
        hint="缺省跟随上层文字色"
        data-test="ico-color"
        @update:model-value="write({ color: $event })"
      />
    </section>

    <PrimBaseFields
      :model-value="modelValue"
      :slots="availableSlots"
      @update:model-value="writeBase"
    />
  </div>
</template>
