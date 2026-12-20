<script setup lang="ts">
/**
 * @fileoverview 编辑器画布底图与参考层，渲染底图、图案、按倍率对齐的网格线及设计边界遮罩。
 */
import { canvasBackdropStyles, finiteOr, twin2dImageUrl } from '@dt/twin2d'
import type { Twin2dCanvas } from '@dt/twin2d'
import { computed } from 'vue'
import type { CSSProperties } from 'vue'

import { toLocalPoint } from '../scripts/viewportOps'
import type { Twin2dViewport } from '../scripts/viewportOps'

const MIN_GRID_STEP_PX = 4 // 显示网格线的最小屏幕格距
const DESIGN_ORIGIN = { x: 0, y: 0 } // 设计坐标系原点
const DECORATION_STYLE: CSSProperties = { pointerEvents: 'none' } // 禁止拦截指针事件的装饰层样式

const props = defineProps<{
  /** 画布配置，包含尺寸、网格步长与显示开关。 */
  canvas: Twin2dCanvas
  /** 当前视口变换状态。 */
  view: Twin2dViewport
}>()

/** 设计坐标原点对应的视口局部坐标。 */
const origin = computed(() => toLocalPoint(props.view, DESIGN_ORIGIN))

/** 当前缩放倍率下的网格屏幕格距。 */
const step = computed(
  () => finiteOr(props.canvas.grid, 0) * finiteOr(props.view.scale, 1),
)

/** 是否渲染网格参考线。 */
const showLines = computed(
  () => props.canvas.showGrid && step.value >= MIN_GRID_STEP_PX,
)

/** 设计画布边界框的定位与尺寸样式。 */
const frameStyle = computed<CSSProperties>(() => {
  const scale = finiteOr(props.view.scale, 1)
  const width = Math.max(0, finiteOr(props.canvas.width, 0) * scale)
  const height = Math.max(0, finiteOr(props.canvas.height, 0) * scale)
  return {
    left: `${finiteOr(origin.value.x, 0)}px`,
    top: `${finiteOr(origin.value.y, 0)}px`,
    width: `${width}px`,
    height: `${height}px`,
  }
})

/** 底图与图案容器的定位与缩放样式。 */
const backdropStyle = computed<CSSProperties>(() => ({
  left: `${finiteOr(origin.value.x, 0)}px`,
  top: `${finiteOr(origin.value.y, 0)}px`,
  width: `${Math.max(0, finiteOr(props.canvas.width, 0))}px`,
  height: `${Math.max(0, finiteOr(props.canvas.height, 0))}px`,
  transform: `scale(${finiteOr(props.view.scale, 1)})`,
  transformOrigin: '0 0',
}))

/** 画布背景底图与图案层的样式配置。 */
const backdrop = computed(() =>
  canvasBackdropStyles(props.canvas, twin2dImageUrl),
)

/** 网格线层的格距与起点样式变量。 */
const linesStyle = computed<Record<string, string>>(() => ({
  '--t2-grid-step': `${step.value}px`,
  '--t2-grid-x': `${finiteOr(origin.value.x, 0)}px`,
  '--t2-grid-y': `${finiteOr(origin.value.y, 0)}px`,
}))
</script>

<template>
  <div
    class="dt-twin2d-grid"
    :style="DECORATION_STYLE"
    aria-hidden="true"
    data-test="grid"
  >
    <div
      class="dt-twin2d-grid__backdrop"
      :style="backdropStyle"
      data-test="grid-backdrop"
    >
      <div
        class="dt-twin2d-grid__fill t2-backdrop"
        :style="backdrop.background"
        data-test="grid-background"
      />
      <div
        class="dt-twin2d-grid__fill t2-backdrop-pattern"
        :style="backdrop.pattern"
        data-test="grid-pattern"
      />
    </div>
    <div
      v-if="showLines"
      class="dt-twin2d-grid__lines"
      :style="linesStyle"
      data-test="grid-lines"
    />
    <div
      class="dt-twin2d-grid__frame"
      :style="frameStyle"
      data-test="grid-frame"
    />
  </div>
</template>

<style scoped lang="scss">
.dt-twin2d-grid {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.dt-twin2d-grid__backdrop {
  position: absolute;
}

.dt-twin2d-grid__fill {
  position: absolute;
  inset: 0;
}

.dt-twin2d-grid__lines {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(to right, var(--fx-grid-line) 1px, transparent 1px),
    linear-gradient(to bottom, var(--fx-grid-line) 1px, transparent 1px);
  background-position: var(--t2-grid-x) var(--t2-grid-y);
  background-size: var(--t2-grid-step) var(--t2-grid-step);
}

.dt-twin2d-grid__frame {
  position: absolute;
  box-shadow:
    0 0 0 1px var(--border-default),
    0 0 0 9999px var(--fx-scrim);
}
</style>
