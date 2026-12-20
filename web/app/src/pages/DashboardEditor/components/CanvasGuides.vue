<script setup lang="ts">
/**
 * @fileoverview 画布辅助叠加层，渲染智能对齐参考线、框选矩形与拖拽几何读数浮标。
 */
import type { NodeBox, DesignSize } from '@dt/runtime'
import { computed, type CSSProperties } from 'vue'

import type { GuideLine } from '@/features/dashboard/canvasSnap'
import type { DragReadout } from '../scripts/canvasDrag'

const props = defineProps<{
  guides: readonly GuideLine[]
  /** 正在拖拽的框选矩形，未框选时为空。 */
  marquee: NodeBox | null
  design: DesignSize
  /** 拖拽中的实时几何读数，未拖拽时为空。 */
  readout: DragReadout | null
  /** 画布当前生效倍率。 */
  scale: number
}>()

/**
 * 生成参考线的唯一标识键。
 * @param guide 参考线描述
 */
function keyOf(guide: GuideLine): string {
  return `${guide.orientation}:${guide.pos}:${guide.from}:${guide.to}`
}

const marqueeStyle = computed<CSSProperties>(() => ({
  left: `${props.marquee?.x ?? 0}px`,
  top: `${props.marquee?.y ?? 0}px`,
  width: `${props.marquee?.w ?? 0}px`,
  height: `${props.marquee?.h ?? 0}px`,
}))

const readoutText = computed(() => {
  const current = props.readout
  if (current === null) return ''
  return current.kind === 'move'
    ? `${Math.round(current.x)}, ${Math.round(current.y)}`
    : `${Math.round(current.w)} × ${Math.round(current.h)}`
})

const readoutStyle = computed<CSSProperties>(() => {
  const divisor = props.scale > 0 ? props.scale : 1
  return {
    left: `${props.readout?.left ?? 0}px`,
    top: `${props.readout?.top ?? 0}px`,
    transform: `scale(${1 / divisor}) translate(0, calc(-100% - 4px))`,
  }
})
</script>

<template>
  <svg
    v-if="guides.length > 0"
    class="dt-guides"
    :viewBox="`0 0 ${design.width} ${design.height}`"
    preserveAspectRatio="none"
  >
    <line
      v-for="guide in guides"
      :key="keyOf(guide)"
      :x1="guide.orientation === 'v' ? guide.pos : guide.from"
      :y1="guide.orientation === 'v' ? guide.from : guide.pos"
      :x2="guide.orientation === 'v' ? guide.pos : guide.to"
      :y2="guide.orientation === 'v' ? guide.to : guide.pos"
    />
  </svg>
  <div v-if="marquee !== null" class="dt-marquee" :style="marqueeStyle"></div>
  <div v-if="readout !== null" class="dt-readout" :style="readoutStyle">
    {{ readoutText }}
  </div>
</template>

<style scoped lang="scss">
.dt-guides {
  position: absolute;
  inset: 0;
  z-index: 99999;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}

.dt-guides line {
  stroke: var(--state-danger);
  stroke-width: 1;
  stroke-dasharray: 5 3;
  vector-effect: non-scaling-stroke;
}

.dt-marquee {
  position: absolute;
  z-index: 99998;
  pointer-events: none;
  border: 1px solid var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
}

.dt-readout {
  position: absolute;
  z-index: 99999;
  padding: 2px 6px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
  color: var(--text-primary);
  font-size: 12px;
  white-space: nowrap;
  pointer-events: none;
  transform-origin: top left;
}
</style>
