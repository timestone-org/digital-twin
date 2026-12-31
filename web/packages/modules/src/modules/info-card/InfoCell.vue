<script lang="ts">
/** @fileoverview 信息卡片单格组件，展示标签、读数与单位、涨跌对比、百分比细轨、图标及状态点，并支持点击联动。 */
import type { CellState } from './cells'

// 读数状态对应的样式类名映射
const STATE_CLASS: Record<CellState, string> = {
  ok: '',
  pending: 'ic-value--pending',
  error: 'ic-value--error',
  unbound: 'ic-value--unbound',
}
</script>

<script setup lang="ts">
import { computed, type CSSProperties } from 'vue'

import type { CardCell } from './cells'
import type { CardLook } from './look'

const props = defineProps<{ cell: CardCell; look: CardLook }>()

const emit = defineEmits<{ pick: [value: string] }>()

const cornerSrc = computed(() =>
  props.look.icon.mode === 'corner' ? props.cell.icon : '',
)

const emoji = computed(() =>
  props.look.icon.mode === 'corner' && props.cell.icon === ''
    ? props.cell.emoji
    : '',
)

const hasBadge = computed(
  () =>
    props.look.icon.mode === 'badge' &&
    (props.cell.icon !== '' || props.cell.emoji !== ''),
)

const hasLabel = computed(() => props.cell.label !== '')

const compare = computed(() => props.cell.compare)

const cellClasses = computed(() => [
  ...props.look.classes,
  hasLabel.value ? `ic-cell--label-${props.look.labelPlace}` : '',
  { 'ic-cell--pick': props.cell.emitValue !== '' },
])

const cellStyle = computed<CSSProperties>(() => ({
  ...props.look.vars,
  ...props.cell.vars,
}))

const labelClasses = computed(() => [
  'ic-label',
  { 'ic-label--hit': props.cell.labelIsHit },
])

const valueClasses = computed(() => [
  'ic-value',
  STATE_CLASS[props.cell.state],
  {
    'ic-value--gradient': props.cell.gradient,
    'ic-value--plain': !props.cell.digit,
    'ic-value--blink': props.cell.blink,
  },
])

const valueTitle = computed(() =>
  props.cell.reason === '' ? undefined : props.cell.reason,
)

/**
 * 处理指标格点击并在配置联动值时上抛事件。
 * @param event 点击事件
 */
function onPick(event: MouseEvent): void {
  if (props.cell.emitValue === '') return
  event.stopPropagation()
  emit('pick', props.cell.emitValue)
}
</script>

<template>
  <div class="ic-cell" :class="cellClasses" :style="cellStyle" @click="onPick">
    <img
      v-if="cornerSrc !== ''"
      class="ic-corner"
      :src="cornerSrc"
      alt=""
      aria-hidden="true"
      loading="lazy"
    />
    <i v-else-if="emoji !== ''" class="ic-corner ic-corner--emoji">{{
      emoji
    }}</i>
    <span v-if="hasBadge" class="ic-badge" aria-hidden="true">
      <img
        v-if="cell.icon !== ''"
        class="ic-badge__img"
        :src="cell.icon"
        alt=""
        loading="lazy"
      />
      <template v-else>{{ cell.emoji }}</template>
    </span>
    <div class="ic-text">
      <span v-if="hasLabel" :class="labelClasses">{{ cell.label }}</span>
      <span class="ic-read">
        <span :class="valueClasses" :title="valueTitle">{{ cell.text }}</span>
        <i v-if="cell.unit !== ''" class="ic-unit">{{ cell.unit }}</i>
      </span>
      <span v-if="compare !== null" class="ic-compare">
        <span class="ic-compare__arrow" aria-hidden="true">{{
          compare.arrow
        }}</span>
        <span class="ic-compare__delta">{{ compare.text }}</span>
        <i v-if="compare.label !== ''" class="ic-compare__label">{{
          compare.label
        }}</i>
      </span>
      <span
        v-if="cell.percentRail !== null"
        class="ic-percent-rail"
        :class="{ 'ic-percent-rail--scaled': cell.percentRail.min > 0 }"
        aria-hidden="true"
      >
        <span :style="{ width: cell.percentRail.fill + '%' }" />
      </span>
      <span
        v-if="cell.percentRail && cell.percentRail.min > 0"
        class="ic-percent-scale"
        aria-hidden="true"
      >
        <span>{{ cell.percentRail.min }}%</span>
        <span>{{ (cell.percentRail.min + 100) / 2 }}%</span>
        <span>100%</span>
      </span>
    </div>
    <i
      v-if="cell.dot !== null"
      class="ic-dot"
      role="img"
      :aria-label="cell.dot.text"
      :title="cell.dot.text"
    />
  </div>
</template>

<style scoped lang="scss">
@use './variants';
</style>
