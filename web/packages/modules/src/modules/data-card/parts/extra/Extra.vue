<script setup lang="ts">
/**
 * @fileoverview 数据卡片附加字段部件的渲染组件，展示标签、读数与单位。
 */
import { computed, type CSSProperties } from 'vue'

import type { CardPartProps, CardSlotKey } from '../../../../cardParts/types'
import { CARD_SLOT_KEYS } from '../../../../cardParts/types'
import { readEnum, readNumber, readText } from '../../../../shared/config'
import {
  fmtDecimal,
  fmtNumber,
  fmtTrim,
  toNumOrNull,
} from '../../../../shared/format'
import { cellState, reasonOf } from '../../../../shared/slotState'

const props = defineProps<CardPartProps>()

/** 当前附加字段读取的数据槽位。 */
const slot = computed<CardSlotKey>(() =>
  readEnum(props.part.slot, CARD_SLOT_KEYS, 'extra1'),
)

const raw = computed(() => props.cell.values[slot.value])

const state = computed(() =>
  cellState(props.meta.slots[slot.value], raw.value, props.meta.hasSlots),
)

const reason = computed(() =>
  reasonOf(state.value, props.meta.slots[slot.value]),
)

const numeric = computed(() => toNumOrNull(raw.value))

const hasValue = computed(() => state.value === 'ok' && numeric.value !== null)

const text = computed(() => {
  if (!hasValue.value || numeric.value === null)
    return props.cell.format.emptyText
  const precision = readNumber(props.part.precision, 1)
  const { fixedDecimals, thousands } = props.cell.format
  if (fixedDecimals) return fmtDecimal(numeric.value, precision, thousands)
  return thousands
    ? fmtNumber(numeric.value, precision)
    : fmtTrim(numeric.value, precision)
})

const label = computed(() => readText(props.part.label))

const unit = computed(() => readText(props.part.unit))

const style = computed<CSSProperties>(() => ({
  fontSize: `${String(readNumber(props.part.size, 12))}px`,
}))

/** 附加字段读数的文字样式。 */
const numStyle = computed<CSSProperties>(() => {
  const color = readText(props.part.color)
  if (!hasValue.value || color === '') return {}
  return { color }
})
</script>

<template>
  <span class="dc-extra" :style="style">
    <i v-if="label !== ''" class="dc-extra__label">{{ label }}</i>
    <b
      class="dc-extra__num"
      :class="`dc-extra__num--${state}`"
      :style="numStyle"
      :title="reason === '' ? text : reason"
      >{{ text }}</b
    >
    <i v-if="hasValue && unit !== ''" class="dc-extra__unit">{{ unit }}</i>
  </span>
</template>

<style scoped lang="scss">
.dc-extra {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  min-width: 0;
  line-height: 1.3;
}

.dc-extra__label {
  flex: none;
  color: var(--text-disabled);
  font-style: normal;
}

.dc-extra__num {
  overflow: hidden;
  color: var(--text-primary);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.dc-extra__num--pending {
  color: var(--text-secondary);
  opacity: 0.7;
}

.dc-extra__num--unbound {
  color: var(--text-disabled);
}

.dc-extra__num--error {
  color: var(--state-danger);
}

.dc-extra__unit {
  flex: none;
  color: var(--text-secondary);
  font-style: normal;
}
</style>
