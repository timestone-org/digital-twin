<script setup lang="ts">
/**
 * @fileoverview 节点样式画布的悬停与 Alt/菜单 X-Ray 透视预览框浮层组件。
 */
import type { CSSProperties } from 'vue'
import { computed } from 'vue'

import type { StudioHoverPreview } from '../scripts/styleStudioPicking'

const props = defineProps<{ preview: StudioHoverPreview }>()

const boxStyle = computed<CSSProperties>(() => {
  const { rect } = props.preview.item
  return {
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${Math.max(4, rect.w)}px`,
    height: `${Math.max(4, rect.h)}px`,
  }
})
</script>

<template>
  <div
    class="t2so-hover"
    :class="{ 't2so-hover--xray': preview.isXray }"
    :style="boxStyle"
    aria-hidden="true"
    data-test="studio-hover-preview"
  >
    <div class="t2so-hover__tag">
      <span v-if="preview.isXray" class="t2so-hover__prefix">透视</span>
      <span class="t2so-hover__name">{{ preview.item.label }}</span>
      <span v-if="preview.total > 1" class="t2so-hover__stack">
        {{ preview.index + 1 }}/{{ preview.total }}
      </span>
    </div>
  </div>
</template>

<style scoped lang="scss">
.t2so-hover {
  position: absolute;
  border: calc(1.5px * var(--t2ss-inv, 1)) dashed var(--accent-primary);
  border-radius: calc(2px * var(--t2ss-inv, 1));
  background: rgba(var(--accent-primary-rgb), 0.06);
  pointer-events: none;
  z-index: 24;

  &--xray {
    border: calc(2px * var(--t2ss-inv, 1)) dashed var(--state-warning);
    background: rgba(var(--state-warning-rgb), 0.12);
    z-index: 28;
  }
}

.t2so-hover__tag {
  position: absolute;
  bottom: calc(100% + 4px * var(--t2ss-inv, 1));
  left: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 240px;
  padding: 2px 6px;
  border: 1px solid var(--border-hover);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--text-primary);
  font-size: 11px;
  line-height: 1.3;
  white-space: nowrap;
  pointer-events: none;
  transform: scale(var(--t2ss-inv, 1));
  transform-origin: bottom left;

  .t2so-hover--xray & {
    border-color: var(--state-warning);
  }
}

.t2so-hover__prefix {
  color: var(--state-warning-on-surface);
  font-weight: 600;
}

.t2so-hover__name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.t2so-hover__stack {
  flex: none;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(var(--accent-primary-rgb), 0.16);
  color: var(--accent-on-surface);
  font-variant-numeric: tabular-nums;

  .t2so-hover--xray & {
    background: rgba(var(--state-warning-rgb), 0.18);
    color: var(--state-warning-on-surface);
  }
}
</style>
