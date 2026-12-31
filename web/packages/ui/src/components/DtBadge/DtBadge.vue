<script setup lang="ts">
/** @fileoverview 锚定在默认插槽右上角的计数或红点徽标组件。 */
import { computed } from 'vue'
import type { DtIntent } from '@dt/contracts'
import { INTENT_COLORS } from '../../shared/intentColors'

const DEFAULT_MAX = 99 // 默认计数上限

const props = withDefaults(
  defineProps<{
    value?: number | string
    /** 计数上限，超了显示 `n+`。 */
    max?: number
    /** 退化成不带数字的小圆点。 */
    dot?: boolean
    intent?: DtIntent
    /** 计数为 0 时也显示。 */
    showZero?: boolean
    ariaLabel?: string
  }>(),
  { max: DEFAULT_MAX, dot: false, intent: 'danger', showZero: false },
)

/** 根据当前语义色生成局部配色变量。 */
const accentVars = computed<Record<string, string>>(() => {
  const { fill, onFill } = INTENT_COLORS[props.intent]
  return { '--_a': fill, '--_on': onFill }
})

const upperBound = computed(() =>
  Number.isFinite(props.max) && props.max >= 0 ? props.max : DEFAULT_MAX,
)

const label = computed(() => {
  const value = props.value
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  if (value > upperBound.value) return `${upperBound.value}+`
  return Number.isFinite(value) ? String(value) : ''
})

/** 判断徽标是否需要显示。 */
const visible = computed(() => {
  if (props.dot) return true
  if (label.value === '') return false
  return props.value !== 0 || props.showZero
})

/** 计算徽标的可访问名称。 */
const accessibleName = computed(
  () => props.ariaLabel ?? (props.dot ? '有新内容' : label.value),
)
</script>

<template>
  <span class="dt-badge">
    <slot />
    <span
      v-if="visible"
      class="dt-badge__mark"
      :class="{ 'dt-badge__mark--dot': dot }"
      :style="accentVars"
      role="status"
      :aria-label="accessibleName"
    >
      <template v-if="!dot">{{ label }}</template>
    </span>
  </span>
</template>

<style scoped lang="scss">
.dt-badge {
  position: relative;
  display: inline-flex;

  &__mark {
    position: absolute;
    top: 0;
    right: 0;
    z-index: 1;
    box-sizing: border-box;
    display: inline-block;
    min-width: 18px;
    max-width: 120px;
    height: 18px;
    padding: 0 5px;
    overflow: hidden;
    background: var(--_a);
    color: var(--_on);
    font-family: var(--font-sans);
    font-size: var(--ctl-hint-fs-sm);
    font-weight: 600;
    line-height: 18px;
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
    border-radius: var(--radius-pill);
    box-shadow: 0 0 0 2px var(--surface-base);
    transform: translate(50%, -50%);

    &--dot {
      min-width: 0;
      width: 8px;
      height: 8px;
      padding: 0;
    }
  }
}
</style>
