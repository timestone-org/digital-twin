<script setup lang="ts">
/**
 * @fileoverview 数据卡片读数部件，用于展示数据格的主读数、状态占位与单位。
 */
import { computed, type CSSProperties } from 'vue'

import type { CardPartProps } from '../../../../cardParts/types'
import {
  readBoolean,
  readEnum,
  readNumber,
  readText,
} from '../../../../shared/config'
import {
  fmtDecimal,
  fmtNumber,
  fmtTrim,
  isPresent,
  toNumOrNull,
} from '../../../../shared/format'
import { cellState, reasonOf } from '../../../../shared/slotState'

const props = defineProps<CardPartProps>()

const FONTS = ['digit', 'sans'] as const // 可选读数字体标识
const AUTO_SIZE = 'clamp(18px, 22cqw, 56px)' // 自适应字号尺寸

const numeric = computed(() => toNumOrNull(props.cell.values.value))

const state = computed(() =>
  cellState(
    props.meta.slots.value,
    props.cell.values.value,
    props.meta.hasSlots,
  ),
)

const reason = computed(() => reasonOf(state.value, props.meta.slots.value))

const text = computed(() => {
  const raw = props.cell.values.value
  if (typeof raw === 'string')
    return raw === '' ? props.cell.format.emptyText : raw
  const num = numeric.value
  if (num === null) return props.cell.format.emptyText
  const { precision, fixedDecimals, thousands } = props.cell.format
  if (fixedDecimals) return fmtDecimal(num, precision, thousands)
  return thousands ? fmtNumber(num, precision) : fmtTrim(num, precision)
})

const hasValue = computed(
  () =>
    state.value === 'ok' &&
    (isPresent(numeric.value) || text.value !== props.cell.format.emptyText),
)

const style = computed<CSSProperties>(() => {
  const size = readNumber(props.part.size, 0)
  const glow = readNumber(props.part.glow, 0)
  const color = readText(props.part.color, 'var(--accent-primary)')
  const base = { fontSize: size === 0 ? AUTO_SIZE : `${String(size)}px` }
  if (!hasValue.value) return base
  return {
    ...base,
    color,
    ...(glow === 0 ? {} : { textShadow: `0 0 ${String(glow)}px ${color}` }),
  }
})

const isDigitFont = computed(
  () => readEnum(props.part.font, FONTS, 'digit') === 'digit',
)

const showUnit = computed(
  () =>
    readBoolean(props.part.showUnit, true) &&
    props.cell.format.unit !== '' &&
    hasValue.value,
)

const unitStyle = computed<CSSProperties>(() => ({
  fontSize: `${String(readNumber(props.part.unitSize, 12))}px`,
}))
</script>

<template>
  <span class="dc-value">
    <b
      class="dc-value__num"
      :class="[
        `dc-value__num--${state}`,
        { 'dc-value__num--digit': isDigitFont },
      ]"
      :style="style"
      :title="reason === '' ? text : reason"
      >{{ hasValue ? text : cell.format.emptyText }}</b
    >
    <i v-if="showUnit" class="dc-value__unit" :style="unitStyle">{{
      cell.format.unit
    }}</i>
  </span>
</template>

<style scoped lang="scss">
.dc-value {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}

.dc-value__num {
  overflow: hidden;
  font-weight: 600;
  line-height: 1.1;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dc-value__num--pending {
  color: var(--text-secondary);
  opacity: 0.7;
}

.dc-value__num--unbound {
  color: var(--text-disabled);
}

.dc-value__num--error {
  color: var(--state-danger);
}

.dc-value__num--digit {
  font-family: var(--font-digit, var(--font-display, inherit));
  font-variant-numeric: tabular-nums;
}

.dc-value__unit {
  flex: none;
  color: var(--text-secondary);
  font-style: normal;
}
</style>
