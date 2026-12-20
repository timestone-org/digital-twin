<script setup lang="ts">
/**
 * @fileoverview 文本图元属性编辑表单，涵盖文本来源、排版、溢出处理、阴影、文字描边与基础图元属性。
 */
import {
  TWIN_2D_TEXT_ALIGNS,
  TWIN_2D_TEXT_BASELINES,
  TWIN_2D_TXT_SRC_KINDS,
} from '@dt/twin2d'
import type {
  Twin2dPrimBase,
  Twin2dSlot,
  Twin2dTextAlign,
  Twin2dTextBaseline,
  Twin2dTextOutline,
  Twin2dTxtPrim,
  Twin2dTxtSrc,
  Twin2dTxtSrcKind,
} from '@dt/twin2d'
import type { FontValue } from '@dt/contracts'
import {
  DtButton,
  DtCheckbox,
  DtDisclosure,
  DtInput,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'
import { computed } from 'vue'

import { enumOptions } from '../../../scripts/inspectorFields'
import ColorField from '../../fields/ColorField.vue'
import ShadowList from '../../fields/ShadowList.vue'
import PrimBaseFields from './PrimBaseFields.vue'

const props = defineProps<{
  modelValue: Twin2dTxtPrim
  slots?: readonly Twin2dSlot[]
}>()

const NO_SLOTS: readonly Twin2dSlot[] = Object.freeze([]) // 空数据槽列表默认常量
const availableSlots = computed<readonly Twin2dSlot[]>(
  () => props.slots ?? NO_SLOTS,
)

const emit = defineEmits<{
  'update:modelValue': [Twin2dTxtPrim]
  blur: []
}>()

const INHERITED_COLOR = 'currentColor' // 默认继承前景色
const SIZE_RANGE = { min: 1, step: 1 } // 字号输入范围
const LINE_RANGE = { min: 0.5, step: 0.05 } // 行高倍数输入范围
const OUTLINE_RANGE = { min: 0.5, step: 0.5 } // 文字描边宽度输入范围
const SPACING_RANGE = { step: 0.1 } // 字距输入步长
const NEED_NOWRAP = '要跟「不换行」一起勾才看得见：会换行的文本溢不出去' // 省略号依赖提示文案
const NEED_SLOT = '请填写槽位标识，否则将显示空文本。' // 空槽位提示文案

// 文本来源中文标签
const SRC_LABELS: Readonly<Record<Twin2dTxtSrcKind, string>> = {
  lit: '固定文本',
  slot: '槽位读数',
  label: '节点显示名',
  id: '节点 id',
  badge: '节点角标',
}

// 横向对齐中文标签
const ALIGN_LABELS: Readonly<Record<Twin2dTextAlign, string>> = {
  start: '左',
  center: '中',
  end: '右',
}

// 文本基线中文标签
const BASELINE_LABELS: Readonly<Record<Twin2dTextBaseline, string>> = {
  auto: '跟随',
  baseline: '基线',
  center: '居中',
}

// 字重下拉选项
const WEIGHT_OPTIONS = [
  { value: '', label: '跟随' },
  { value: '400', label: '常规' },
  { value: '500', label: '中等' },
  { value: '600', label: '半粗' },
  { value: '700', label: '加粗' },
]

const SRC_OPTIONS = enumOptions(TWIN_2D_TXT_SRC_KINDS, SRC_LABELS) // 文本来源下拉选项
const ALIGN_OPTIONS = enumOptions(TWIN_2D_TEXT_ALIGNS, ALIGN_LABELS) // 横向对齐下拉选项
const BASELINE_OPTIONS = enumOptions(TWIN_2D_TEXT_BASELINES, BASELINE_LABELS) // 基线下拉选项

const src = computed(() => props.modelValue.src)

const literal = computed(() => (src.value.kind === 'lit' ? src.value.text : ''))

const slotKey = computed(() =>
  src.value.kind === 'slot' ? src.value.slot : '',
)

const font = computed(() => props.modelValue.font)

const outline = computed(() => props.modelValue.outline)

/**
 * 更新文本图元的部分属性。
 * @param patch 需要更新的字段
 */
function write(patch: Partial<Twin2dTxtPrim>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 更新文本图元的基础属性。
 * @param base 新的基础属性
 */
function writeBase(base: Twin2dPrimBase): void {
  emit('update:modelValue', { ...props.modelValue, ...base })
}

/**
 * 更新文本来源配置。
 * @param next 新的文本来源
 */
function writeSrc(next: Twin2dTxtSrc): void {
  write({ src: next })
}

/**
 * 切换文本来源类型。
 * @param next 目标来源类型值
 */
function writeKind(next: string): void {
  const kind = TWIN_2D_TXT_SRC_KINDS.find((item) => item === next)
  if (kind === undefined || kind === src.value.kind) return
  if (kind === 'lit') writeSrc({ kind, text: '' })
  else if (kind === 'slot') writeSrc({ kind, slot: '' })
  else writeSrc({ kind })
}

/**
 * 更新文本横向对齐方式。
 * @param next 目标对齐方式值
 */
function writeAlign(next: string): void {
  const align = TWIN_2D_TEXT_ALIGNS.find((item) => item === next)
  if (align !== undefined) write({ align })
}

/**
 * 更新文本基线对齐方式。
 * @param next 目标基线选项值
 */
function writeBaseline(next: string): void {
  const baseline = TWIN_2D_TEXT_BASELINES.find((item) => item === next)
  if (baseline !== undefined) write({ baseline })
}

/**
 * 更新字体配置中的指定字段，空值时移除该字段。
 * @param key 字体属性名
 * @param value 新的属性值
 */
function writeFont<K extends keyof FontValue>(
  key: K,
  value: FontValue[K],
): void {
  const next: FontValue = { ...font.value }
  if (value === undefined || value === '') delete next[key]
  else next[key] = value
  write({ font: next })
}

/**
 * 更新字体字重，空值时恢复跟随主题。
 * @param raw 下拉选项字符串值
 */
function writeWeight(raw: string): void {
  writeFont('weight', raw === '' ? undefined : Number(raw))
}

/**
 * 切换文字描边启用状态。
 * @param on 是否启用文字描边
 */
function toggleOutline(on: boolean): void {
  write({ outline: on ? { width: 1, color: INHERITED_COLOR } : null })
}

/**
 * 更新文字描边的部分属性。
 * @param patch 需要更新的描边字段
 */
function writeOutline(patch: Partial<Twin2dTextOutline>): void {
  const at = outline.value
  if (at !== null) write({ outline: { ...at, ...patch } })
}
</script>

<template>
  <div class="flex flex-col gap-3" @focusout="emit('blur')">
    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">文本</h4>
      <DtSelect
        :model-value="src.kind"
        :options="SRC_OPTIONS"
        label="来源"
        size="sm"
        data-test="txt-kind"
        @update:model-value="writeKind"
      />
      <DtInput
        v-if="src.kind === 'lit'"
        :model-value="literal"
        label="文字"
        hint="文本首尾的空格将保留。"
        size="sm"
        data-test="txt-literal"
        @update:model-value="writeSrc({ kind: 'lit', text: $event })"
      />
      <DtInput
        v-if="src.kind === 'slot'"
        :model-value="slotKey"
        label="槽键"
        placeholder="heat"
        size="sm"
        :error="slotKey.trim() === '' ? NEED_SLOT : ''"
        data-test="txt-slot"
        @update:model-value="writeSrc({ kind: 'slot', slot: $event })"
      />
      <div
        v-if="src.kind === 'slot' && availableSlots.length > 0"
        class="flex flex-wrap gap-1"
        role="group"
        aria-label="已有数据槽快选"
        data-test="txt-slot-chips"
      >
        <DtButton
          v-for="item in availableSlots"
          :key="item.key"
          size="xs"
          :variant="slotKey === item.key ? 'soft' : 'outline'"
          :intent="slotKey === item.key ? 'primary' : 'neutral'"
          :title="item.key"
          :data-test="`txt-slot-chip-${item.key}`"
          @click="writeSrc({ kind: 'slot', slot: item.key })"
        >
          {{ item.label ? `${item.label} (${item.key})` : item.key }}
        </DtButton>
      </div>
    </section>

    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">排版</h4>
      <div class="grid grid-cols-2 gap-1.5">
        <DtInput
          :model-value="font.family ?? ''"
          label="字体"
          placeholder="留空 = 跟随主题"
          size="sm"
          data-test="txt-family"
          @update:model-value="writeFont('family', $event)"
        />
        <DtNumberInput
          :model-value="font.size"
          :range="SIZE_RANGE"
          label="字号"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="txt-size"
          @update:model-value="writeFont('size', $event)"
        />
        <DtSelect
          :model-value="String(font.weight ?? '')"
          :options="WEIGHT_OPTIONS"
          label="字重"
          size="sm"
          data-test="txt-weight"
          @update:model-value="writeWeight"
        />
        <DtNumberInput
          :model-value="font.letterSpacing"
          :range="SPACING_RANGE"
          label="字距"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="txt-spacing"
          @update:model-value="writeFont('letterSpacing', $event)"
        />
        <DtNumberInput
          :model-value="modelValue.lineHeight ?? undefined"
          :range="LINE_RANGE"
          label="行高倍数"
          hint="留空 = 跟随主题"
          size="sm"
          :steppers="false"
          data-test="txt-line"
          @update:model-value="write({ lineHeight: $event ?? null })"
        />
      </div>
      <ColorField
        :model-value="font.color ?? ''"
        label="文字色"
        hint="留空 = 跟随上层"
        @update:model-value="writeFont('color', $event)"
      />
      <div class="grid grid-cols-2 gap-1.5">
        <DtSelect
          :model-value="modelValue.align"
          :options="ALIGN_OPTIONS"
          label="横向对齐"
          size="sm"
          data-test="txt-align"
          @update:model-value="writeAlign"
        />
        <DtSelect
          :model-value="modelValue.baseline"
          :options="BASELINE_OPTIONS"
          label="基线"
          size="sm"
          data-test="txt-baseline"
          @update:model-value="writeBaseline"
        />
      </div>
    </section>

    <PrimBaseFields
      :model-value="modelValue"
      :slots="availableSlots"
      @update:model-value="writeBase"
    />

    <DtDisclosure
      title="溢出、阴影与文字描边"
      :default-open="false"
      data-test="txt-advanced"
    >
      <section class="flex flex-col gap-1.5">
        <h4 class="text-xs font-medium text-text-secondary">溢出</h4>
        <DtCheckbox
          :model-value="modelValue.nowrap"
          label="不换行"
          data-test="txt-nowrap"
          @update:model-value="write({ nowrap: $event })"
        />
        <DtCheckbox
          :model-value="modelValue.ellipsis"
          label="溢出显示省略号"
          data-test="txt-ellipsis"
          @update:model-value="write({ ellipsis: $event })"
        />
        <p
          v-if="modelValue.ellipsis && !modelValue.nowrap"
          class="text-xs text-state-danger"
          data-test="txt-ellipsis-hint"
        >
          {{ NEED_NOWRAP }}
        </p>
        <DtCheckbox
          :model-value="modelValue.titleAttr"
          label="悬停时显示完整文本"
          data-test="txt-title"
          @update:model-value="write({ titleAttr: $event })"
        />
      </section>

      <section class="flex flex-col gap-1.5">
        <h4 class="text-xs font-medium text-text-secondary">阴影与描边</h4>
        <ShadowList
          :model-value="modelValue.shadows"
          hint="未设置阴影层时，不显示阴影。"
          data-test="txt-shadows"
          @update:model-value="write({ shadows: $event })"
        />
        <DtCheckbox
          :model-value="outline !== null"
          label="启用文字描边"
          data-test="txt-outline"
          @update:model-value="toggleOutline"
        />
        <div v-if="outline !== null" class="flex flex-col gap-1.5">
          <DtNumberInput
            :model-value="outline.width"
            :range="OUTLINE_RANGE"
            label="描边宽"
            unit="px"
            size="sm"
            :steppers="false"
            data-test="txt-outline-width"
            @update:model-value="writeOutline({ width: $event ?? 1 })"
          />
          <ColorField
            :model-value="outline.color"
            :fallback="INHERITED_COLOR"
            label="描边色"
            @update:model-value="writeOutline({ color: $event })"
          />
        </div>
      </section>
    </DtDisclosure>
  </div>
</template>
