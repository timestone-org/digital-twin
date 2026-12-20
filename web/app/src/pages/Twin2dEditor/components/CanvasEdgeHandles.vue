<script setup lang="ts">
/**
 * @fileoverview 选中连线的编辑把手层，支持拖拽拐点、调整端点及双击删除拐点。
 */
import type {
  Pt,
  Twin2dCanvas,
  Twin2dEdge,
  Twin2dEdgeStyle,
  Twin2dNode,
  Twin2dNodeStyle,
} from '@dt/twin2d'
import { computed, onBeforeUnmount, shallowRef } from 'vue'

import { twin2dClaimPointer } from '../scripts/gestureFrame'
import { snapAtScale, snapThresholdOf } from '../scripts/snapping'
import {
  TWIN_2D_DROP_SNAP_PX,
  dropEndpoint,
  edgePolyline,
  moveWaypoint,
  removeWaypoint,
} from '../scripts/waypointOps'
import type { Twin2dSnapOptions } from '../scripts/snapping'
import type {
  Twin2dGestureEnd,
  Twin2dGestureFrame,
  Twin2dGestureKind,
  Twin2dGestureSpec,
} from '../scripts/useCanvasPointer'
import { canvasViewBox, screenToDesignPx } from '../scripts/viewportOps'

const HANDLE_PX = 5 // 把手屏幕半径
const MIN_POINTS = 2 // 渲染把手所需的最少折线点数

/** 连线两端对应的字段键名。 */
type EndKey = 'from' | 'to'

/** 单枚把手的标识与位置。 */
interface Handle {
  key: string
  at: Pt
}

const props = defineProps<{
  canvas: Twin2dCanvas
  /** 当前选中的连线。 */
  edge: Twin2dEdge
  nodes: readonly Twin2dNode[]
  nodeStyles: readonly Twin2dNodeStyle[]
  edgeStyles: readonly Twin2dEdgeStyle[]
  snap: Twin2dSnapOptions
  /** 当前视口缩放倍率。 */
  scale: number
  /** 启动一次画布手势。 */
  startGesture: (spec: Twin2dGestureSpec) => boolean
  cancelGesture: () => void
}>()

const emit = defineEmits<{
  /** 拖拽过程中的临时连线草稿，为空时恢复显示正式数据。 */
  preview: [edge: Twin2dEdge | null]
  /** 手势结束或删除拐点时提交更新后的连线。 */
  change: [edge: Twin2dEdge]
}>()

const draft = shallowRef<Twin2dEdge | null>(null)

/** 当前是否存在本组件发起的进行中手势。 */
let live = false

/** 当前用于渲染的连线数据。 */
const shown = computed<Twin2dEdge>(() => draft.value ?? props.edge)

const viewBox = computed(() => canvasViewBox(props.canvas))

const radius = computed(() => screenToDesignPx(HANDLE_PX, props.scale))

/** 端点吸附距离阈值。 */
const dropThreshold = computed(() =>
  snapThresholdOf(props.scale, TWIN_2D_DROP_SNAP_PX),
)

/** 连线两端的把手坐标列表。 */
const ends = computed<readonly { key: EndKey; at: Pt }[]>(() => {
  const points = edgePolyline(
    shown.value,
    props.nodes,
    props.nodeStyles,
    props.edgeStyles,
  )
  const first = points[0]
  const last = points[points.length - 1]
  if (points.length < MIN_POINTS || first === undefined || last === undefined) {
    return []
  }
  return [
    { key: 'from', at: first },
    { key: 'to', at: last },
  ]
})

/** 连线拐点的把手坐标列表。 */
const bends = computed<readonly Handle[]>(() =>
  shown.value.waypoints.map((point, order) => ({
    key: `bend-${order}`,
    at: point,
  })),
)

/**
 * 计算当前手势帧对应的吸附选项。
 * @param frame 当前手势帧
 */
function snapOf(frame: Twin2dGestureFrame): Twin2dSnapOptions {
  return snapAtScale(props.snap, props.scale, frame.alt)
}

/** 清空当前草稿连线并通知上层。 */
function clearDraft(): void {
  if (draft.value === null) return
  draft.value = null
  emit('preview', null)
}

/** 提交当前草稿连线并清空本地草稿。 */
function settle(): void {
  const next = draft.value
  clearDraft()
  if (next !== null) emit('change', next)
}

/**
 * 结束当前把手拖拽手势。
 * @param end 手势结束方式
 */
function finish(end: Twin2dGestureEnd): void {
  live = false
  if (end === 'cancelled') clearDraft()
  else settle()
}

/**
 * 更新并通知当前的临时草稿连线。
 * @param next 最新草稿连线，为空时表示清除草稿
 */
function drawDraft(next: Twin2dEdge | null): void {
  draft.value = next
  emit('preview', next)
}

/**
 * 启动一次连线把手拖拽手势。
 * @param kind 手势类型
 * @param event 起手指针事件
 * @param of 根据当前手势帧计算草稿连线的函数
 */
function runGesture(
  kind: Twin2dGestureKind,
  event: PointerEvent,
  of: (frame: Twin2dGestureFrame) => Twin2dEdge | null,
): void {
  if (!twin2dClaimPointer(event)) return
  let base: Twin2dEdge | null = null
  /** 判断基准连线是否已在手势期间被外部替换。 */
  const stale = (): boolean => base !== null && base !== props.edge
  /**
   * 应用单帧位移并刷新草稿连线。
   * @param frame 当前手势帧
   */
  const step = (frame: Twin2dGestureFrame): void => {
    if (!frame.moved || stale()) return
    base = props.edge
    drawDraft(of(frame))
  }
  live = props.startGesture({
    kind,
    event,
    onMove: step,
    onEnd: (frame, end) => {
      if (end !== 'cancelled') step(frame)
      finish(stale() ? 'cancelled' : end)
    },
  })
}

/**
 * 开始拖拽指定拐点把手。
 * @param index 拐点索引
 * @param event 起手指针事件
 */
function grabBend(index: number, event: PointerEvent): void {
  const from = props.edge.waypoints[index]
  if (from === undefined) return
  runGesture('bend', event, (frame) => ({
    ...props.edge,
    waypoints: moveWaypoint(
      props.edge.waypoints,
      index,
      { x: from.x + frame.dx, y: from.y + frame.dy },
      snapOf(frame),
    ),
  }))
}

/**
 * 开始拖拽指定端点把手。
 * @param key 端点字段键名
 * @param event 起手指针事件
 */
function grabEnd(key: EndKey, event: PointerEvent): void {
  runGesture('endpoint', event, (frame) => {
    const drop = dropEndpoint(
      props.nodes,
      props.nodeStyles,
      frame.to,
      dropThreshold.value,
    )
    if (drop === null) return null
    const edge = props.edge
    return key === 'from' ? { ...edge, from: drop } : { ...edge, to: drop }
  })
}

/**
 * 删除指定索引处的拐点并提交连线变更。
 * @param index 拐点索引
 */
function dropBend(index: number): void {
  emit('change', {
    ...props.edge,
    waypoints: removeWaypoint(props.edge.waypoints, index),
  })
}

onBeforeUnmount(() => {
  if (!live) return
  settle()
  props.cancelGesture()
})
</script>

<template>
  <svg
    class="dt-edge-handles"
    :viewBox="viewBox"
    :width="canvas.width"
    :height="canvas.height"
    data-test="edge-handles"
  >
    <rect
      v-for="end in ends"
      :key="end.key"
      class="dt-edge-handles__end"
      :x="end.at.x - radius"
      :y="end.at.y - radius"
      :width="radius * 2"
      :height="radius * 2"
      data-test="edge-end-handle"
      :data-id="end.key"
      @pointerdown="grabEnd(end.key, $event)"
    />
    <circle
      v-for="(bend, order) in bends"
      :key="bend.key"
      class="dt-edge-handles__bend"
      :cx="bend.at.x"
      :cy="bend.at.y"
      :r="radius"
      data-test="edge-bend-handle"
      :data-id="bend.key"
      @pointerdown="grabBend(order, $event)"
      @dblclick="dropBend(order)"
    />
  </svg>
</template>

<style scoped lang="scss">
.dt-edge-handles {
  position: absolute;
  inset: 0;
  overflow: visible;
  pointer-events: none;
}

.dt-edge-handles__end,
.dt-edge-handles__bend {
  fill: var(--surface-panel);
  stroke: var(--accent-primary);
  vector-effect: non-scaling-stroke;
  stroke-width: 1.5;
  pointer-events: auto;
  cursor: move;
}

.dt-edge-handles__end {
  cursor: crosshair;
}
</style>
