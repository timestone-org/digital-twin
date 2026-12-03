<script setup lang="ts">
/**
 * @fileoverview DtTag —— 行内徽标。自成一轴（20/24px 高）：撑到控件的 32/40px
 * 会把每一行表格都拉高一截。
 */
import { computed } from 'vue'
import type { DtIntent } from '@dt/contracts'
import { INTENT_COLORS } from '../../shared/intentColors'

const props = withDefaults(
  defineProps<{ intent?: DtIntent; size?: 'sm' | 'md'; mono?: boolean }>(),
  { intent: 'neutral', size: 'sm', mono: false },
)

const accent = computed(() => {
  const { tintRgb, foreground } = INTENT_COLORS[props.intent]
  return { '--_t-rgb': tintRgb, '--_foreground': foreground }
})
</script>

<template>
  <span
    class="dt-tag"
    :class="[`dt-tag--${size}`, { 'dt-tag--mono': mono }]"
    :style="accent"
  >
    <slot />
  </span>
</template>

<style scoped lang="scss">
.dt-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid rgba(var(--_t-rgb), 0.35);
  background: rgba(var(--_t-rgb), 0.12);
  border-radius: var(--radius-pill);
  color: var(--_foreground);
  // 高度由 height 定死；行高等于字号的话，里面再包一层 truncate 会裁掉下划线
  line-height: 1.4;
  white-space: nowrap;

  &--sm {
    height: 20px;
    padding: 0 8px;
    font-size: var(--font-size-caption);
  }

  &--md {
    height: 24px;
    padding: 0 10px;
    font-size: var(--font-size-compact);
  }

  &--mono {
    font-family: var(--font-mono);
  }
}
</style>
