<script setup lang="ts">
/**
 * @fileoverview 从端口或设备轮廓拖出的连线预览层，跟踪指针并抛出新连线的起止端点。
 */
import { portWorldPos } from '@dt/twin2d'
import type {
  Pt,
  Twin2dCanvas,
  Twin2dEndpoint,
  Twin2dNode,
  Twin2dNodeStyle,
} from '@dt/twin2d'
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'

import { snapThresholdOf } from '../scripts/snapping'
import {
  TWIN_2D_DROP_SNAP_PX,
  dropEndpoint,
  resolveEdgeEnd,
} from '../scripts/waypointOps'
import type {
  Twin2dGestureEnd,
  Twin2dGestureSpec,
} from '../scripts/useCanvasPointer'
import { canvasViewBox, screenToDesignPx } from '../scripts/viewportOps'

const DOT_PX = 4 // 落点圆点的屏幕半径

/** 节点实例与其样式的配对。 */
interface NodePair {
  node: Twin2dNode
  style: Twin2dNodeStyle
}

/** 连线拖拽的起手信息。 */
interface LinkGrab {
  nodeId: string
  portId: string
  event: PointerEvent
  t?: number | undefined
}

const props = defineProps<{
  canvas: Twin2dCanvas
  /** 起手位置信息，为空时表示当前未在拉线。 */
  source: LinkGrab | null
  nodes: readonly Twin2dNode[]
  nodeStyles: readonly Twin2dNodeStyle[]
  /** 当前视口缩放倍率。 */
  scale: number
  /** 启动一次画布手势。 */
  startGesture: (spec: Twin2dGestureSpec) => boolean
  cancelGesture: () => void
}>()

const emit = defineEmits<{
  /** 松手落到目标节点时抛出新连线两端。 */
  connect: [from: Twin2dEndpoint, to: Twin2dEndpoint]
  /** 当前拉线手势结束时通知上层清理起手状态。 */
  done: []
}>()

/** 当前手势起手端点。 */
const from = shallowRef<Twin2dEndpoint | null>(null)
/** 起手端点在画布设计坐标系中的位置。 */
const origin = shallowRef<Pt | null>(null)
/** 指针当前所在的设计坐标位置。 */
const tip = shallowRef<Pt | null>(null)
/** 当前吸附到的目标端点。 */
const target = shallowRef<Twin2dEndpoint | null>(null)

/** 当前是否存在本组件发起的进行中手势。 */
let live = false
/** 最近一次已启动手势的起手事件。 */
let started: PointerEvent | null = null

const viewBox = computed(() => canvasViewBox(props.canvas))

const dotRadius = computed(() => screenToDesignPx(DOT_PX, props.scale))

const dropThreshold = computed(() =>
  snapThresholdOf(props.scale, TWIN_2D_DROP_SNAP_PX),
)

/**
 * 查找指定节点及其对应样式。
 * @param nodeId 节点 ID
 */
function pairOf(nodeId: string): NodePair | null {
  const node = props.nodes.find((item) => item.id === nodeId)
  if (node === undefined) return null
  const style = props.nodeStyles.find((item) => item.id === node.styleId)
  return style === undefined ? null : { node, style }
}

/**
 * 计算起手端点在画布设计坐标系中的位置。
 * @param pair 节点与样式配对
 * @param end 起手端点
 */
function sourcePoint(pair: NodePair, end: Twin2dEndpoint): Pt | null {
  if (
    end.t === null &&
    portWorldPos(pair.node, pair.style, end.portId) === null
  )
    return null
  const toward: Pt = { x: pair.node.x, y: pair.node.y }
  return resolveEdgeEnd(end, pair.node, pair.style, toward).point
}

/** 清空本地预览状态。 */
function clearGesture(): void {
  from.value = null
  origin.value = null
  tip.value = null
  target.value = null
}

/**
 * 结束当前拉线手势并按结果抛出连线或完成事件。
 * @param end 手势结束方式
 */
function finish(end: Twin2dGestureEnd): void {
  if (!live) return
  live = false
  const start = from.value
  const drop = target.value
  clearGesture()
  if (end !== 'cancelled' && start !== null && drop !== null) {
    emit('connect', start, drop)
  }
  emit('done')
}

/**
 * 更新当前指针落点并计算目标吸附端点。
 * @param at 指针当前设计坐标
 */
function track(at: Pt): void {
  tip.value = at
  const drop = dropEndpoint(
    props.nodes,
    props.nodeStyles,
    at,
    dropThreshold.value,
  )
  const own = from.value?.nodeId ?? ''
  target.value = drop === null || drop.nodeId === own ? null : drop
}

/**
 * 从指定端点启动一次拉线预览手势。
 * @param end 起手端点
 * @param event 起手指针事件
 */
function begin(end: Twin2dEndpoint, event: PointerEvent): void {
  const pair = pairOf(end.nodeId)
  const at = pair === null ? null : sourcePoint(pair, end)
  if (at === null) {
    emit('done')
    return
  }
  from.value = end
  origin.value = at
  tip.value = at
  target.value = null
  live = props.startGesture({
    kind: 'link',
    event,
    onMove: (frame) => track(frame.to),
    onEnd: (_frame, end) => finish(end),
  })
  if (!live) {
    clearGesture()
    emit('done')
  }
}

/** 预览虚线终点坐标。 */
const tipPoint = computed<Pt | null>(() => {
  const drop = target.value
  const at = origin.value
  if (drop === null || at === null) return tip.value
  const pair = pairOf(drop.nodeId)
  return pair === null
    ? tip.value
    : resolveEdgeEnd(drop, pair.node, pair.style, at).point
})

watch(
  () => props.source,
  (next) => {
    if (next === null || next.event === started) return
    started = next.event
    begin(
      { nodeId: next.nodeId, portId: next.portId, t: next.t ?? null },
      next.event,
    )
  },
)

onBeforeUnmount(() => {
  if (!live) return
  finish('interrupted')
  props.cancelGesture()
})
</script>

<template>
  <svg
    v-if="origin !== null && tipPoint !== null"
    class="dt-connect"
    :viewBox="viewBox"
    :width="canvas.width"
    :height="canvas.height"
    aria-hidden="true"
    data-test="connect-preview"
  >
    <line
      class="dt-connect__line"
      :x1="origin.x"
      :y1="origin.y"
      :x2="tipPoint.x"
      :y2="tipPoint.y"
      data-test="connect-line"
    />
    <circle
      v-if="target !== null"
      class="dt-connect__dot"
      :cx="tipPoint.x"
      :cy="tipPoint.y"
      :r="dotRadius"
      data-test="connect-dot"
    />
  </svg>
</template>

<style scoped lang="scss">
.dt-connect {
  position: absolute;
  inset: 0;
  overflow: visible;
  pointer-events: none;
}

.dt-connect__line {
  stroke: var(--accent-primary);
  stroke-dasharray: 6 4;
  vector-effect: non-scaling-stroke;
  stroke-width: 1.5;
}

.dt-connect__dot {
  fill: var(--accent-primary);
}
</style>
