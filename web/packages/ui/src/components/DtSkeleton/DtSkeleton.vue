<script setup lang="ts">
/** @fileoverview 加载占位骨架组件。 */
import { computed } from 'vue'

const LAST_LINE_WIDTH = '60%' // 多行骨架末行宽度。

const props = withDefaults(
  defineProps<{
    /** 多行文本骨架的行数。 */
    lines?: number
    /** 是否渲染为圆形占位。 */
    circle?: boolean
  }>(),
  { lines: 0, circle: false },
)

const lineCount = computed(() =>
  Number.isFinite(props.lines) && props.lines > 0 ? Math.floor(props.lines) : 0,
)

/**
 * 计算指定骨架行的宽度。
 * @param index 从 1 开始的行号
 */
function lineWidth(index: number): string {
  return index === lineCount.value && lineCount.value > 1
    ? LAST_LINE_WIDTH
    : '100%'
}
</script>

<template>
  <div v-if="lineCount > 0" class="dt-skeleton-lines">
    <span
      v-for="line in lineCount"
      :key="line"
      class="dt-skeleton dt-skeleton--line"
      :style="{ width: lineWidth(line) }"
    />
  </div>
  <span
    v-else
    class="dt-skeleton dt-skeleton--block"
    :class="{ 'dt-skeleton--circle': circle }"
  />
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-skeleton {
  border-radius: var(--radius-sm);
  background: linear-gradient(
    100deg,
    var(--surface-sunken) 30%,
    rgba(var(--accent-primary-rgb), 0.1) 50%,
    var(--surface-sunken) 70%
  );
  background-size: 200% 100%;
  animation: dt-skeleton-shimmer 1.6s linear infinite;

  &--line {
    height: 14px;
  }

  &--block {
    display: block;
  }

  &--circle {
    border-radius: var(--radius-pill);
  }
}

.dt-skeleton-lines {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

@include ctl.reduced-motion {
  .dt-skeleton {
    animation: none;
  }
}
</style>
