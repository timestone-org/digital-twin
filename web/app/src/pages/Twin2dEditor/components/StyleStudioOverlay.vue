<script setup lang="ts">
/** @fileoverview 节点样式画布直操叠加层，展示连接轮廓、图元选框、缩放手柄、锚点、引脚句柄、参考线与矢量顶点。 */
import type {
  Twin2dAnchor9,
  Twin2dNodeStyle,
  Twin2dPrim,
  Twin2dSide,
} from '@dt/twin2d'
import { DtButton } from '@dt/ui'
import { computed } from 'vue'
import type { CSSProperties } from 'vue'

import type { Twin2dOrderMove } from '../scripts/nodeOps'
import { TWIN_2D_PRIM_KIND_LABELS } from '../scripts/primTreeRows'
import type { Twin2dPointSeq } from '../scripts/shapeText'
import type { Twin2dGuideLine } from '../scripts/snapping'
import {
  STUDIO_ANCHOR_SPOTS,
  styleOutlineSvgPath,
  stylePortHandle,
} from '../scripts/styleStudioOps'
import type {
  Twin2dLocalRect,
  Twin2dStudioResizeHandle,
  Twin2dStylePortHandle,
} from '../scripts/styleStudioOps'
import {
  vecOverlaySvgPath,
  vecPickedOverlayPoints,
  vecPolyOverlayPoints,
} from '../scripts/styleStudioVecPick'

// 缩放手柄方向与提示文案
const RESIZE_HANDLES: readonly {
  key: Twin2dStudioResizeHandle
  label: string
}[] = [
  { key: 'e', label: '拖动调整宽度' },
  { key: 's', label: '拖动调整高度' },
  { key: 'se', label: '拖动调整宽高' },
]

// 填充内缩手柄边方向与提示文案
const FILL_EDGES: readonly { side: Twin2dSide; label: string }[] = [
  { side: 'top', label: '拖动调整上内缩' },
  { side: 'right', label: '拖动调整右内缩' },
  { side: 'bottom', label: '拖动调整下内缩' },
  { side: 'left', label: '拖动调整左内缩' },
]

const props = defineProps<{
  nodeStyle: Twin2dNodeStyle
  selectedPrimNode: Twin2dPrim | null
  selectedRect: Twin2dLocalRect | null
  hoveredRect: Twin2dLocalRect | null
  selectedPort: string
  showOutline: boolean
  guides: readonly Twin2dGuideLine[]
  pickedPoints?: Twin2dPointSeq | null
  pickingTarget?: 'poly' | 'path' | null
}>()

const emit = defineEmits<{
  orderPrim: [primId: string, move: Twin2dOrderMove]
  convertAbs: []
  primResizeDown: [handle: Twin2dStudioResizeHandle, event: PointerEvent]
  fillEdgeDown: [side: Twin2dSide, event: PointerEvent]
  pickAnchor: [anchor: Twin2dAnchor9]
  portDown: [handle: Twin2dStylePortHandle, event: PointerEvent]
  nodeResizeDown: [handle: Twin2dStudioResizeHandle, event: PointerEvent]
  vecVertexDown: [index: number, event: PointerEvent]
  vecVertexRemove: [index: number]
}>()

const outlinePath = computed(() =>
  styleOutlineSvgPath(props.nodeStyle.size, props.nodeStyle.outline),
)

const portHandles = computed<readonly Twin2dStylePortHandle[]>(() =>
  props.nodeStyle.ports.map((port) =>
    stylePortHandle(props.nodeStyle.size, props.nodeStyle.outline, port),
  ),
)

const isFlowPrim = computed(() => props.selectedPrimNode?.at.kind === 'flow')
const isFillPrim = computed(() => props.selectedPrimNode?.at.kind === 'fill')
const isAnchorPrim = computed(
  () => props.selectedPrimNode?.at.kind === 'anchor',
)
const canResizePrim = computed(
  () => props.selectedPrimNode !== null && !isFillPrim.value,
)
const selectedAnchor = computed<Twin2dAnchor9 | null>(() => {
  const at = props.selectedPrimNode?.at
  return at?.kind === 'anchor' ? at.anchor : null
})

const picking = computed(() => (props.pickingTarget ?? null) !== null)

const pickedDots = computed(() =>
  picking.value
    ? vecPickedOverlayPoints(
        props.pickedPoints ?? null,
        props.selectedPrimNode,
        props.selectedRect,
      )
    : [],
)

const pickedPath = computed(() => {
  const closed =
    props.pickingTarget === 'poly' &&
    props.selectedPrimNode?.kind === 'vec' &&
    props.selectedPrimNode.shape.kind === 'poly' &&
    props.selectedPrimNode.shape.closed
  return vecOverlaySvgPath(pickedDots.value, closed)
})

const polyVertices = computed(() =>
  picking.value
    ? []
    : vecPolyOverlayPoints(props.selectedPrimNode, props.selectedRect),
)

/** 生成局部矩形对应的定位样式对象。 @param rect 局部矩形区域 */
function rectBoxStyle(rect: Twin2dLocalRect): CSSProperties {
  return {
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${Math.max(4, rect.w)}px`,
    height: `${Math.max(4, rect.h)}px`,
  }
}
</script>

<template>
  <span
    v-for="guide in guides"
    :key="`${guide.axis}:${guide.at}`"
    class="t2so-guide"
    :class="`t2so-guide--${guide.axis}`"
    data-test="studio-snap-guide"
    :style="
      guide.axis === 'x' ? { left: `${guide.at}px` } : { top: `${guide.at}px` }
    "
  />

  <svg
    v-if="showOutline"
    class="t2so-outline"
    :viewBox="`0 0 ${Math.max(1, nodeStyle.size.w)} ${Math.max(1, nodeStyle.size.h)}`"
    aria-hidden="true"
    data-test="studio-outline-svg"
  >
    <path class="t2so-outline__path" :d="outlinePath" />
  </svg>

  <div
    v-if="hoveredRect !== null"
    class="t2so-hover"
    :style="rectBoxStyle(hoveredRect)"
    aria-hidden="true"
  />

  <div
    v-if="selectedRect !== null && selectedPrimNode !== null"
    class="t2so-sel"
    :style="rectBoxStyle(selectedRect)"
    data-test="studio-prim-selection"
  >
    <span class="t2so-sel__tag">
      {{ selectedPrimNode.id }} ·
      {{ TWIN_2D_PRIM_KIND_LABELS[selectedPrimNode.kind] }}
    </span>

    <div
      v-if="isFlowPrim"
      class="t2so-flow-bar"
      data-test="studio-flow-bar"
      @pointerdown.stop
    >
      <span class="t2so-flow-label">排流</span>
      <DtButton
        size="xs"
        variant="ghost"
        intent="neutral"
        icon="chevron-up"
        aria-label="同级前移"
        title="同级前移"
        data-test="studio-flow-prev"
        @click="emit('orderPrim', selectedPrimNode.id, 'backward')"
      />
      <DtButton
        size="xs"
        variant="ghost"
        intent="neutral"
        icon="chevron-down"
        aria-label="同级后移"
        title="同级后移"
        data-test="studio-flow-next"
        @click="emit('orderPrim', selectedPrimNode.id, 'forward')"
      />
      <DtButton
        size="xs"
        variant="soft"
        intent="primary"
        data-test="studio-convert-abs"
        @click="emit('convertAbs')"
      >
        转为自由定位
      </DtButton>
    </div>

    <template v-if="canResizePrim">
      <span
        v-for="handle in RESIZE_HANDLES"
        :key="handle.key"
        class="t2so-handle"
        :class="`t2so-handle--${handle.key}`"
        :title="handle.label"
        :data-test="`studio-prim-resize-${handle.key}`"
        @pointerdown="emit('primResizeDown', handle.key, $event)"
      />
    </template>

    <template v-if="isFillPrim">
      <span
        v-for="edge in FILL_EDGES"
        :key="edge.side"
        class="t2so-inset"
        :class="`t2so-inset--${edge.side}`"
        :title="edge.label"
        :data-test="`studio-fill-edge-${edge.side}`"
        @pointerdown="emit('fillEdgeDown', edge.side, $event)"
      />
    </template>
  </div>

  <template v-if="isAnchorPrim">
    <span
      v-for="spot in STUDIO_ANCHOR_SPOTS"
      :key="spot.anchor"
      class="t2so-anchor"
      :class="{ 't2so-anchor--active': selectedAnchor === spot.anchor }"
      :style="{
        left: `${spot.rx * nodeStyle.size.w}px`,
        top: `${spot.ry * nodeStyle.size.h}px`,
      }"
      :title="`锚点：${spot.label}`"
      :data-test="`studio-anchor-${spot.anchor}`"
      @pointerdown.stop="emit('pickAnchor', spot.anchor)"
    />
  </template>

  <template v-if="showOutline">
    <span
      v-for="handle in portHandles"
      :key="handle.port.id"
      class="t2so-port"
      :class="{ 't2so-port--picked': handle.port.id === selectedPort }"
      :data-side="handle.side"
      :data-test="`studio-port-${handle.port.id}`"
      :style="{ left: `${handle.at.x}px`, top: `${handle.at.y}px` }"
      :title="`${handle.port.name || handle.port.id} · 拖动调整位置`"
      @pointerdown="emit('portDown', handle, $event)"
    >
      <span class="t2so-port__arrow" />
      <span class="t2so-port__label">
        {{ handle.port.name || handle.port.id }}
      </span>
    </span>
  </template>

  <span
    v-for="handle in RESIZE_HANDLES"
    :key="`node-${handle.key}`"
    class="t2so-node-handle"
    :class="`t2so-node-handle--${handle.key}`"
    :title="handle.label"
    :data-test="`studio-node-resize-${handle.key}`"
    @pointerdown="emit('nodeResizeDown', handle.key, $event)"
  />

  <template v-if="pickedDots.length > 0">
    <svg
      v-if="pickedPath !== ''"
      class="t2so-vec-svg"
      :viewBox="`0 0 ${Math.max(1, nodeStyle.size.w)} ${Math.max(1, nodeStyle.size.h)}`"
      aria-hidden="true"
      data-test="studio-pick-preview"
    >
      <path class="t2so-vec-path" :d="pickedPath" />
    </svg>
    <span
      v-for="(pt, idx) in pickedDots"
      :key="`pick-${idx}`"
      class="t2so-vec-dot t2so-vec-dot--pick"
      :style="{ left: `${pt.x}px`, top: `${pt.y}px` }"
      :data-test="`studio-pick-dot-${idx}`"
    />
  </template>

  <template v-if="polyVertices.length > 0">
    <span
      v-for="(pt, idx) in polyVertices"
      :key="`vtx-${idx}`"
      class="t2so-vec-dot t2so-vec-dot--vertex"
      :style="{ left: `${pt.x}px`, top: `${pt.y}px` }"
      :title="`拖动顶点 #${idx + 1}${polyVertices.length > 2 ? '（右键删除）' : ''}`"
      :data-test="`studio-vec-vertex-${idx}`"
      @pointerdown="emit('vecVertexDown', idx, $event)"
      @contextmenu.prevent.stop="emit('vecVertexRemove', idx)"
    />
  </template>

  <span class="t2so-size-pill" data-test="studio-size-pill">
    {{ nodeStyle.size.w }} × {{ nodeStyle.size.h }} px
  </span>
</template>

<style scoped lang="scss">
.t2so-outline {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
  z-index: 20;
}

.t2so-outline__path {
  fill: none;
  stroke: var(--accent-primary);
  stroke-width: calc(1.25px * var(--t2ss-inv, 1));
  stroke-dasharray: calc(4px * var(--t2ss-inv, 1))
    calc(3px * var(--t2ss-inv, 1));
  opacity: 0.78;
}

.t2so-guide {
  position: absolute;
  pointer-events: none;
  z-index: 35;
}

.t2so-guide--x {
  top: -20px;
  bottom: -20px;
  width: calc(1px * var(--t2ss-inv, 1));
  background: var(--state-warning);
}

.t2so-guide--y {
  left: -20px;
  right: -20px;
  height: calc(1px * var(--t2ss-inv, 1));
  background: var(--state-warning);
}

.t2so-hover {
  position: absolute;
  border: calc(1px * var(--t2ss-inv, 1)) dashed var(--accent-primary);
  border-radius: calc(2px * var(--t2ss-inv, 1));
  pointer-events: none;
  z-index: 24;
  opacity: 0.75;
}

.t2so-sel {
  position: absolute;
  border: calc(1.5px * var(--t2ss-inv, 1)) solid var(--accent-primary);
  border-radius: calc(2px * var(--t2ss-inv, 1));
  pointer-events: none;
  z-index: 26;
}

.t2so-sel__tag {
  position: absolute;
  bottom: calc(100% + 4px * var(--t2ss-inv, 1));
  left: 0;
  padding: 1px 5px;
  border-radius: var(--radius-sm);
  background: var(--accent-primary);
  color: var(--text-on-emphasis);
  font-size: 10px;
  line-height: 1.3;
  white-space: nowrap;
  transform: scale(var(--t2ss-inv, 1));
  transform-origin: bottom left;
}

.t2so-flow-bar {
  position: absolute;
  bottom: calc(100% + 22px * var(--t2ss-inv, 1));
  left: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  white-space: nowrap;
  pointer-events: auto;
  transform: scale(var(--t2ss-inv, 1));
  transform-origin: bottom left;
  z-index: 40;
}

.t2so-flow-label {
  font-size: var(--font-size-caption);
  color: var(--text-secondary);
}

.t2so-handle,
.t2so-node-handle {
  position: absolute;
  width: calc(8px * var(--t2ss-inv, 1));
  height: calc(8px * var(--t2ss-inv, 1));
  border: calc(1.5px * var(--t2ss-inv, 1)) solid var(--accent-primary);
  border-radius: calc(2px * var(--t2ss-inv, 1));
  background: var(--surface-base);
  pointer-events: auto;
  z-index: 32;
}

.t2so-handle--e,
.t2so-node-handle--e {
  top: 50%;
  right: calc(-4px * var(--t2ss-inv, 1));
  transform: translateY(-50%);
  cursor: ew-resize;
}

.t2so-handle--s,
.t2so-node-handle--s {
  bottom: calc(-4px * var(--t2ss-inv, 1));
  left: 50%;
  transform: translateX(-50%);
  cursor: ns-resize;
}

.t2so-handle--se,
.t2so-node-handle--se {
  right: calc(-4px * var(--t2ss-inv, 1));
  bottom: calc(-4px * var(--t2ss-inv, 1));
  cursor: nwse-resize;
}

.t2so-node-handle {
  background: var(--accent-primary);
  border-color: var(--surface-base);
}

.t2so-inset {
  position: absolute;
  background: var(--accent-primary);
  opacity: 0.7;
  pointer-events: auto;
  z-index: 30;
}

.t2so-inset--top,
.t2so-inset--bottom {
  left: 25%;
  right: 25%;
  height: calc(4px * var(--t2ss-inv, 1));
  cursor: ns-resize;
}

.t2so-inset--top {
  top: calc(-2px * var(--t2ss-inv, 1));
}

.t2so-inset--bottom {
  bottom: calc(-2px * var(--t2ss-inv, 1));
}

.t2so-inset--left,
.t2so-inset--right {
  top: 25%;
  bottom: 25%;
  width: calc(4px * var(--t2ss-inv, 1));
  cursor: ew-resize;
}

.t2so-inset--left {
  left: calc(-2px * var(--t2ss-inv, 1));
}

.t2so-inset--right {
  right: calc(-2px * var(--t2ss-inv, 1));
}

.t2so-anchor {
  position: absolute;
  width: calc(8px * var(--t2ss-inv, 1));
  height: calc(8px * var(--t2ss-inv, 1));
  border: calc(1.5px * var(--t2ss-inv, 1)) solid var(--accent-primary);
  border-radius: 50%;
  background: var(--surface-base);
  transform: translate(-50%, -50%);
  cursor: pointer;
  z-index: 34;
}

.t2so-anchor--active {
  background: var(--accent-primary);
}

.t2so-port {
  position: absolute;
  width: calc(10px * var(--t2ss-inv, 1));
  height: calc(10px * var(--t2ss-inv, 1));
  border: calc(1.5px * var(--t2ss-inv, 1)) solid var(--accent-primary);
  border-radius: 50%;
  background: var(--surface-base);
  transform: translate(-50%, -50%);
  cursor: grab;
  z-index: 36;
}

.t2so-port--picked,
.t2so-port:hover {
  background: var(--accent-primary);
}

.t2so-port__arrow {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

.t2so-port[data-side='top'] .t2so-port__arrow {
  bottom: calc(100% + 2px * var(--t2ss-inv, 1));
  left: 50%;
  transform: translateX(-50%);
  border-left: calc(3px * var(--t2ss-inv, 1)) solid transparent;
  border-right: calc(3px * var(--t2ss-inv, 1)) solid transparent;
  border-bottom: calc(5px * var(--t2ss-inv, 1)) solid var(--accent-primary);
}

.t2so-port[data-side='bottom'] .t2so-port__arrow {
  top: calc(100% + 2px * var(--t2ss-inv, 1));
  left: 50%;
  transform: translateX(-50%);
  border-left: calc(3px * var(--t2ss-inv, 1)) solid transparent;
  border-right: calc(3px * var(--t2ss-inv, 1)) solid transparent;
  border-top: calc(5px * var(--t2ss-inv, 1)) solid var(--accent-primary);
}

.t2so-port[data-side='left'] .t2so-port__arrow {
  right: calc(100% + 2px * var(--t2ss-inv, 1));
  top: 50%;
  transform: translateY(-50%);
  border-top: calc(3px * var(--t2ss-inv, 1)) solid transparent;
  border-bottom: calc(3px * var(--t2ss-inv, 1)) solid transparent;
  border-right: calc(5px * var(--t2ss-inv, 1)) solid var(--accent-primary);
}

.t2so-port[data-side='right'] .t2so-port__arrow {
  left: calc(100% + 2px * var(--t2ss-inv, 1));
  top: 50%;
  transform: translateY(-50%);
  border-top: calc(3px * var(--t2ss-inv, 1)) solid transparent;
  border-bottom: calc(3px * var(--t2ss-inv, 1)) solid transparent;
  border-left: calc(5px * var(--t2ss-inv, 1)) solid var(--accent-primary);
}

.t2so-port__label {
  position: absolute;
  bottom: calc(100% + 8px * var(--t2ss-inv, 1));
  left: 50%;
  padding: 1px 4px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--text-primary);
  font-size: 10px;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transform: translateX(-50%) scale(var(--t2ss-inv, 1));
  transform-origin: bottom center;
}

.t2so-port:hover .t2so-port__label,
.t2so-port--picked .t2so-port__label {
  opacity: 1;
}

.t2so-size-pill {
  position: absolute;
  top: calc(100% + 10px * var(--t2ss-inv, 1));
  left: 50%;
  padding: 1px 6px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-pill);
  background: var(--surface-overlay);
  color: var(--text-secondary);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
  transform: translateX(-50%) scale(var(--t2ss-inv, 1));
  transform-origin: top center;
}

.t2so-vec-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
  z-index: 33;
}

.t2so-vec-path {
  fill: none;
  stroke: var(--accent-primary);
  stroke-width: calc(1.5px * var(--t2ss-inv, 1));
  stroke-dasharray: calc(3px * var(--t2ss-inv, 1))
    calc(2px * var(--t2ss-inv, 1));
}

.t2so-vec-dot {
  position: absolute;
  width: calc(8px * var(--t2ss-inv, 1));
  height: calc(8px * var(--t2ss-inv, 1));
  border-radius: 50%;
  transform: translate(-50%, -50%);
  z-index: 34;
}

.t2so-vec-dot--pick {
  border: calc(1.5px * var(--t2ss-inv, 1)) solid var(--text-on-emphasis);
  background: var(--accent-primary);
  pointer-events: none;
}

.t2so-vec-dot--vertex {
  border: calc(1.5px * var(--t2ss-inv, 1)) solid var(--accent-primary);
  background: var(--surface-base);
  cursor: move;
}
</style>
