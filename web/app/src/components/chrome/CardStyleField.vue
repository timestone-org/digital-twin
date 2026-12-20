<script setup lang="ts">
/** @fileoverview 卡片外观单项配置控件，支持布尔、数值、枚举、颜色与内边距编辑。 */
import {
  DtColorInput,
  DtHelpTip,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { computed, useId } from 'vue'

import {
  TITLE_PAD_DEFAULT,
  TITLE_PAD_LABELS,
  unitLabelled,
  type CardField,
} from '@/features/dashboard/cardStyleFields'

const props = defineProps<{
  field: CardField
  value: unknown
  /** 是否禁用当前配置控件。 */
  disabled?: boolean
}>()

const emit = defineEmits<{ update: [value: unknown] }>()

const switchId = useId()

/**
 * 将输入值解析为有效数值，无效时视为未设置。
 * @param value 待解析的原始字段值
 */
function numOf(value: unknown): number | undefined {
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

const num = computed(() => numOf(props.value))

const numText = computed(() => unitLabelled(props.field))
const help = computed(() => {
  const hint =
    props.field.kind === 'num' ? numText.value.hint : props.field.hint
  return [props.field.help, hint].filter(Boolean).join(' ') || undefined
})

const text = computed(() => {
  const value = props.value
  if (typeof value === 'string') return value
  return typeof value === 'number' && Number.isFinite(value)
    ? String(value)
    : ''
})

const on = computed(() =>
  props.field.defaultOn === true ? props.value !== false : props.value === true,
)

const pad = computed<(number | undefined)[]>(() => {
  const raw = props.value
  if (!Array.isArray(raw) || raw.length !== 3)
    return [undefined, undefined, undefined]
  return raw.map((cell) => numOf(cell))
})

/**
 * 更新指定位置的内边距并提交完整内边距值；全空时清除该配置。
 * @param index 内边距项索引
 * @param next 对应位置的新数值
 */
function onPad(index: number, next: number | undefined): void {
  const cells = [...pad.value]
  cells[index] = next
  if (cells.every((cell) => cell === undefined)) {
    emit('update', undefined)
    return
  }
  emit(
    'update',
    TITLE_PAD_DEFAULT.map((fallback, slot) => cells[slot] ?? fallback),
  )
}
</script>

<template>
  <div
    class="min-w-0"
    :data-card-field="field.key"
    :class="{ 'dt-config-grid__wide': field.kind === 'pad3' }"
  >
    <div v-if="field.kind === 'bool'" class="dt-config-toggle">
      <div class="flex min-w-0 items-center gap-1">
        <label :for="switchId" class="text-xs text-text-secondary">{{
          field.label
        }}</label>
        <DtHelpTip v-if="help" :text="help" :label="`${field.label}说明`" />
      </div>
      <DtSwitch
        :id="switchId"
        :model-value="on"
        :aria-label="field.label"
        :disabled="disabled"
        size="sm"
        @update:model-value="emit('update', $event)"
      />
    </div>
    <DtSelect
      v-else-if="field.kind === 'enum'"
      :model-value="text"
      :options="field.options ?? []"
      :label="field.label"
      :disabled="disabled"
      size="sm"
      @update:model-value="emit('update', $event)"
    >
      <template v-if="help" #label-extra>
        <DtHelpTip :text="help" :label="`${field.label}说明`" />
      </template>
    </DtSelect>
    <DtColorInput
      v-else-if="field.kind === 'color'"
      :model-value="text"
      :label="field.label"
      placeholder="#RRGGBB / 变量"
      :disabled="disabled"
      size="sm"
      @update:model-value="emit('update', $event)"
    >
      <template v-if="help" #label-extra>
        <DtHelpTip :text="help" :label="`${field.label}说明`" />
      </template>
    </DtColorInput>
    <fieldset
      v-else-if="field.kind === 'pad3'"
      class="m-0 min-w-0 border-0 p-0"
    >
      <legend
        class="mb-1.5 flex items-center gap-1 text-xs text-text-secondary"
      >
        {{ field.label }} (px)
        <DtHelpTip
          :label="`${field.label}说明`"
          text="上、左右、下分别设置。默认内边距为 8、12、6 像素。"
        />
      </legend>
      <div class="grid grid-cols-3 gap-1.5">
        <DtNumberInput
          v-for="(cell, index) in TITLE_PAD_LABELS"
          :key="cell"
          :model-value="pad[index]"
          :label="cell"
          :placeholder="String(TITLE_PAD_DEFAULT[index])"
          :range="{ min: 0, max: 80 }"
          :steppers="false"
          :disabled="disabled"
          size="sm"
          @update:model-value="onPad(index, $event)"
        />
      </div>
    </fieldset>
    <DtNumberInput
      v-else
      :model-value="num"
      :label="numText.label"
      :placeholder="field.placeholder"
      :range="field.range"
      :disabled="disabled"
      size="sm"
      @update:model-value="emit('update', $event)"
    >
      <template v-if="help" #label-extra>
        <DtHelpTip :text="help" :label="`${numText.label}说明`" />
      </template>
    </DtNumberInput>
  </div>
</template>
