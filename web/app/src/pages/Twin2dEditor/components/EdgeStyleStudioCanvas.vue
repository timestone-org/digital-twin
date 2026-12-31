<script setup lang="ts">
/**
 * @fileoverview 连线样式工作台的交互式预览舞台，支持拖动演示节点并实时调节走线、流动动画与缩放状态。
 */
import { Twin2dEdgeLayer } from '@dt/twin2d'
import type { Pt, Twin2dEdgeStyle } from '@dt/twin2d'
import { DtButton, DtIcon, DtInput, DtSelect } from '@dt/ui'
import { computed, ref } from 'vue'
import type { CSSProperties } from 'vue'

import {
  DEFAULT_EDGE_PREVIEW_LAYOUT,
  EDGE_PREVIEW_NODE_SIZE,
  EDGE_PREVIEW_STAGE,
  TWIN_2D_EDGE_PREVIEW_LAYOUTS,
  buildEdgeStudioScene,
  clampEdgePreviewPos,
} from '../scripts/edgeStylePreview'
import type { Twin2dEdgePreviewLayout } from '../scripts/edgeStylePreview'
import { twin2dClaimPointer } from '../scripts/gestureFrame'
import { clampStudioZoom } from '../scripts/styleStudioMeasure'
import { useCanvasPointer } from '../scripts/useCanvasPointer'

const DEFAULT_ZOOM = 1.25 // 默认预览缩放倍率
const ZOOM_STEP = 0.25 // 单次缩放步长
// 模拟流速下拉选项
const SPEED_OPTIONS = [
  { value: '0.5', label: '0.5× 慢速' },
  { value: '1', label: '1× 标准' },
  { value: '2', label: '2× 快速' },
]

const props = withDefaults(
  defineProps<{
    edgeStyle: Twin2dEdgeStyle
    showGrid?: boolean
    checkerboard?: boolean
  }>(),
  {
    showGrid: true,
    checkerboard: false,
  },
)

const stageEl = ref<HTMLElement | null>(null)
const zoom = ref(DEFAULT_ZOOM)
const layout = ref<Twin2dEdgePreviewLayout>('diagonal')
const fromPos = ref<Pt>({ ...DEFAULT_EDGE_PREVIEW_LAYOUT.from })
const toPos = ref<Pt>({ ...DEFAULT_EDGE_PREVIEW_LAYOUT.to })
const active = ref(true)
const animateFlow = ref(true)
const reversed = ref(false)
const flowSpeed = ref('1')
const sampleLabel = ref('42.5 t/h')

const activePreset = computed(
  () =>
    TWIN_2D_EDGE_PREVIEW_LAYOUTS.find((item) => item.key === layout.value) ??
    DEFAULT_EDGE_PREVIEW_LAYOUT,
)

const speedNum = computed(() => {
  const parsed = Number(flowSpeed.value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
})

const scene = computed(() =>
  buildEdgeStudioScene({
    edgeStyle: props.edgeStyle,
    from: fromPos.value,
    to: toPos.value,
    fromPort: activePreset.value.fromPort,
    toPort: activePreset.value.toPort,
    label: sampleLabel.value,
    active: active.value,
    reversed: reversed.value,
  }),
)

const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`)

const stageTransform = computed<CSSProperties>(() => ({
  width: `${EDGE_PREVIEW_STAGE.width}px`,
  height: `${EDGE_PREVIEW_STAGE.height}px`,
  transform: `scale(${zoom.value})`,
}))

/**
 * 计算演示节点在预览舞台中的定位与尺寸样式。
 * @param pt 演示节点中心坐标
 */
function nodeBoxStyle(pt: Pt): CSSProperties {
  return {
    left: `${pt.x - EDGE_PREVIEW_NODE_SIZE.w / 2}px`,
    top: `${pt.y - EDGE_PREVIEW_NODE_SIZE.h / 2}px`,
    width: `${EDGE_PREVIEW_NODE_SIZE.w}px`,
    height: `${EDGE_PREVIEW_NODE_SIZE.h}px`,
  }
}

const pointer = useCanvasPointer({
  toDesign: (client) => {
    const el = stageEl.value
    if (el === null) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return {
      x: ((client.clientX - rect.left) / rect.width) * EDGE_PREVIEW_STAGE.width,
      y:
        ((client.clientY - rect.top) / rect.height) * EDGE_PREVIEW_STAGE.height,
    }
  },
})

/**
 * 启动起终点演示节点的拖拽手势。
 * @param which 被拖动的演示节点标识
 * @param event 起手指针事件
 */
function startDragEndpoint(which: 'from' | 'to', event: PointerEvent): void {
  if (!twin2dClaimPointer(event)) return
  const origin = which === 'from' ? { ...fromPos.value } : { ...toPos.value }
  pointer.start({
    kind: 'move',
    event,
    onMove: (frame) => {
      const next = clampEdgePreviewPos({
        x: origin.x + frame.dx,
        y: origin.y + frame.dy,
      })
      if (which === 'from') fromPos.value = next
      else toPos.value = next
    },
    onEnd: (_frame, end) => {
      if (end !== 'cancelled') return
      if (which === 'from') fromPos.value = origin
      else toPos.value = origin
    },
  })
}

/**
 * 切换拓扑预设并重置演示节点位置。
 * @param next 目标拓扑预设标识
 */
function applyLayout(next: Twin2dEdgePreviewLayout): void {
  layout.value = next
  const found = TWIN_2D_EDGE_PREVIEW_LAYOUTS.find((item) => item.key === next)
  if (found === undefined) return
  fromPos.value = { ...found.from }
  toPos.value = { ...found.to }
}

/**
 * 将预览画布缩放倍率调整到有效范围内。
 * @param next 目标缩放倍率
 */
function adjustZoom(next: number): void {
  zoom.value = clampStudioZoom(next)
}

/** 放大预览画布。 */
function zoomIn(): void {
  adjustZoom(zoom.value + ZOOM_STEP)
}

/** 缩小预览画布。 */
function zoomOut(): void {
  adjustZoom(zoom.value - ZOOM_STEP)
}

/** 重置预览缩放倍率与当前拓扑的演示节点位置。 */
function resetView(): void {
  zoom.value = DEFAULT_ZOOM
  applyLayout(layout.value)
}

/**
 * 响应鼠标滚轮缩放预览画布。
 * @param event 滚轮事件
 */
function onWheel(event: WheelEvent): void {
  adjustZoom(zoom.value + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP))
}

defineExpose({ zoomIn, zoomOut, resetView })
</script>

<template>
  <section
    class="t2ec-root"
    :class="{
      't2ec-root--grid': showGrid,
      't2ec-root--checker': checkerboard,
    }"
    aria-label="连线样式可视化预览"
    data-test="edge-studio-canvas"
    @wheel.prevent="onWheel"
  >
    <div class="t2ec-topbar">
      <div class="flex min-w-0 flex-wrap items-center gap-1.5">
        <span class="t2ec-hint"
          >拖动两端演示节点可实时测试拐角、曲线与箭头</span
        >
        <div class="t2ec-layouts" role="group" aria-label="拓扑预设">
          <DtButton
            v-for="item in TWIN_2D_EDGE_PREVIEW_LAYOUTS"
            :key="item.key"
            size="xs"
            :variant="layout === item.key ? 'soft' : 'ghost'"
            :intent="layout === item.key ? 'primary' : 'neutral'"
            :data-test="`edge-layout-${item.key}`"
            @click="applyLayout(item.key)"
          >
            {{ item.label }}
          </DtButton>
        </div>
      </div>

      <div class="t2ec-zoom">
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="zoom-out"
          aria-label="缩小画布"
          data-test="edge-zoom-out"
          @click="zoomOut"
        />
        <span class="t2ec-zoom-val" data-test="edge-zoom-val">
          {{ zoomPercent }}
        </span>
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="zoom-in"
          aria-label="放大画布"
          data-test="edge-zoom-in"
          @click="zoomIn"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="focus"
          aria-label="重置视图与端点"
          title="重置缩放与演示节点位置"
          data-test="edge-zoom-reset"
          @click="resetView"
        />
      </div>
    </div>

    <div class="t2ec-viewport">
      <div ref="stageEl" class="t2ec-stage" :style="stageTransform">
        <Twin2dEdgeLayer
          :edges="scene.edges"
          :edge-styles="scene.edgeStyles"
          :nodes="scene.nodes"
          :node-styles="scene.nodeStyles"
          :states="scene.states"
          :animate-flow="animateFlow"
          :flow-speed="speedNum"
          :width="EDGE_PREVIEW_STAGE.width"
          :height="EDGE_PREVIEW_STAGE.height"
        />

        <div
          class="t2ec-node"
          :style="nodeBoxStyle(fromPos)"
          title="拖动起点演示节点"
          data-test="edge-studio-node-src"
          @pointerdown="startDragEndpoint('from', $event)"
        >
          <span class="t2ec-node-title">源设备</span>
          <span class="t2ec-node-sub">起点</span>
        </div>

        <div
          class="t2ec-node"
          :style="nodeBoxStyle(toPos)"
          title="拖动终点演示节点"
          data-test="edge-studio-node-dst"
          @pointerdown="startDragEndpoint('to', $event)"
        >
          <span class="t2ec-node-title">目标设备</span>
          <span class="t2ec-node-sub">终点</span>
        </div>
      </div>
    </div>

    <div class="t2ec-sim" data-test="edge-studio-sim-bar">
      <div class="t2ec-controls">
        <DtButton
          size="xs"
          :pressed="active"
          data-test="edge-sim-active"
          @click="active = !active"
        >
          {{ active ? '活跃态' : '非活跃态' }}
        </DtButton>
        <DtButton
          size="xs"
          :pressed="animateFlow"
          data-test="edge-sim-flow"
          @click="animateFlow = !animateFlow"
        >
          流动动画
        </DtButton>
        <DtButton
          size="xs"
          :pressed="reversed"
          data-test="edge-sim-reverse"
          @click="reversed = !reversed"
        >
          反向
        </DtButton>
        <DtSelect
          class="t2ec-speed"
          :model-value="flowSpeed"
          :options="SPEED_OPTIONS"
          size="sm"
          aria-label="模拟流速"
          data-test="edge-sim-speed"
          @update:model-value="flowSpeed = $event"
        />
        <DtInput
          class="t2ec-label"
          :model-value="sampleLabel"
          placeholder="示例标签"
          size="sm"
          aria-label="示例连线标签"
          data-test="edge-sim-label"
          @update:model-value="sampleLabel = $event"
        />
      </div>

      <div class="t2ec-mini" title="实际尺寸缩略预览">
        <div class="t2ec-mini-stage">
          <Twin2dEdgeLayer
            :edges="scene.edges"
            :edge-styles="scene.edgeStyles"
            :nodes="scene.nodes"
            :node-styles="scene.nodeStyles"
            :states="scene.states"
            :animate-flow="animateFlow"
            :flow-speed="speedNum"
            :width="EDGE_PREVIEW_STAGE.width"
            :height="EDGE_PREVIEW_STAGE.height"
          />
        </div>
        <span class="t2ec-mini-cap">
          <DtIcon name="scan-eye" :size="10" />
          1:1
        </span>
      </div>
    </div>
  </section>
</template>

<style scoped lang="scss">
.t2ec-root {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background-color: var(--surface-base);
  user-select: none;
}

.t2ec-root--grid {
  background-image: radial-gradient(var(--border-default) 1px, transparent 1px);
  background-size: 16px 16px;
}

.t2ec-root--checker {
  background-image:
    linear-gradient(45deg, var(--surface-raised) 25%, transparent 25%),
    linear-gradient(-45deg, var(--surface-raised) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--surface-raised) 75%),
    linear-gradient(-45deg, transparent 75%, var(--surface-raised) 75%);
  background-size: 16px 16px;
  background-position:
    0 0,
    0 8px,
    8px -8px,
    -8px 0;
}

.t2ec-topbar {
  position: relative;
  z-index: 15;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
}

.t2ec-hint {
  padding: 4px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}

.t2ec-layouts,
.t2ec-zoom {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 4px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
}

.t2ec-zoom-val {
  min-width: 40px;
  text-align: center;
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}

.t2ec-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.t2ec-stage {
  position: relative;
  border: 1px dashed var(--border-subtle);
  border-radius: var(--radius-md);
  transform-origin: center center;
}

.t2ec-node {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
  cursor: move;

  &:hover {
    border-color: var(--accent-primary);
  }
}

.t2ec-node-title {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-primary);
  line-height: 1.2;
}

.t2ec-node-sub {
  font-size: 9px;
  color: var(--text-disabled);
}

.t2ec-sim {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  margin: 0 12px 10px;
  padding: 5px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
}

.t2ec-controls {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.t2ec-speed {
  width: 96px;
}

.t2ec-label {
  width: 112px;
}

.t2ec-mini {
  position: relative;
  flex: none;
  width: 84px;
  height: 44px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  pointer-events: none;
}

.t2ec-mini-stage {
  position: relative;
  width: 100%;
  height: 100%;

  :deep(.t2-edges) {
    position: static;
    width: 100%;
    height: 100%;
  }
}

.t2ec-mini-cap {
  position: absolute;
  right: 2px;
  bottom: 1px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 3px;
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--text-disabled);
  font-size: 9px;
}
</style>
