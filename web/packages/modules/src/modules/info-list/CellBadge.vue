<script setup lang="ts">
/**
 * @fileoverview 信息列表行内徽章组件，按来源渲染共用设备状态徽章或自定义样式徽章。
 */
import StatusBadge from '../../shared/StatusBadge.vue'
import type { ListBadgeStyle } from './options'
import type { BadgeView } from './rowAlarm'

defineProps<{ badge: BadgeView; variant: ListBadgeStyle }>()
</script>

<template>
  <StatusBadge v-if="badge.status !== null" :status="badge.status" />
  <span
    v-else
    class="il-badge"
    :class="`il-badge--${variant}`"
    :style="badge.vars"
  >
    <i v-if="variant === 'dot'" class="il-badge__dot" aria-hidden="true" />
    <span class="il-badge__text">{{ badge.text }}</span>
  </span>
</template>

<style scoped lang="scss">
.il-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  color: var(--il-badge-color, var(--il-row-color, var(--accent-secondary)));
  line-height: 1;
  white-space: nowrap;
  gap: 4px;
}

.il-badge--outline {
  padding: 3px 8px;
  border-color: currentColor;
  background: color-mix(in srgb, currentColor 16%, transparent);
  font-size: 11px;
  letter-spacing: 0.04em;
}

.il-badge--solid {
  padding: 4px 8px;
  background: currentColor;
  box-shadow: 0 0 8px color-mix(in srgb, currentColor 45%, transparent);
  font-size: 11px;
  letter-spacing: 0.04em;
}

.il-badge--solid .il-badge__text {
  color: var(--text-inverse);
}

.il-badge--dot {
  padding: 0;
  border-color: transparent;
  background: none;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.il-badge__dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 6px currentColor;
}

.il-badge__text {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
