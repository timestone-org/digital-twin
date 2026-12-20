<script setup lang="ts">
/**
 * @fileoverview 编辑器标注层，按指定叠放层级渲染标注并提供选中、拖动、缩放与端点编辑能力。
 */
import { Twin2dMarkShape } from '@dt/twin2d'
import type { Pt, Twin2dCanvas, Twin2dMark, Twin2dMarkZOrder } from '@dt/twin2d'
import { computed, shallowRef } from 'vue'

import { markSnapBox } from '../scripts/entityBoxes'
import { twin2dClaimPointer } from '../scripts/gestureFrame'
import {
  snapAtScale,
  snapNodeBox,
  snapPoint,
  snapValue,
} from '../scripts/snapping'
import type {
  Twin2dGuideLine,
  Twin2dSnapBox,
  Twin2dSnapOptions,
} from '../scripts/snapping'
import type {
  Twin2dGestureEnd,
  Twin2dGestureFrame,
  Twin2dGestureSpec,
} from '../scripts/useCanvasPointer'
import { canvasViewBox, screenToDesignPx } from '../scripts/viewportOps'
import CanvasMarkHandles from './CanvasMarkHandles.vue'

const MIN_MARK_SIZE = 8 // 标注缩放的最小边长（设计像素）
const HIT_BAND_PX = 10 // 命中带屏幕宽度

const props = withDefaults(
  defineProps<{
    canvas: Twin2dCanvas
    /** 全量标注列表。 */
    marks: readonly Twin2dMark[]
    /** 当前层负责渲染的叠放层级。 */
    layer: Twin2dMarkZOrder
    /** 当前选中的标注 ID 列表。 */
    selectedIds: readonly string[]
    /** 吸附配置参数。 */
    snap: Twin2dSnapOptions
    /** 当前视口缩放倍率。 */
    scale: number
    /** 启动一次画布手势。 */
    startGesture: (spec: Twin2dGestureSpec) => boolean
    /** 外部参与吸附对齐的目标包围盒列表。 */
    peers?: readonly Twin2dSnapBox[]
    /** 是否启用交互编辑能力。 */
    editable: boolean
  }>(),
  { peers: () => [] },
)

const emit = defineEmits<{
  /** 选中标注时触发。 */
  pick: [id: string, additive: boolean]
  /** 手势结束时提交更新后的全量标注列表。 */
  change: [marks: readonly Twin2dMark[]]
  /** 更新当前拖拽时显示的对齐参考线。 */
  guides: [lines: readonly Twin2dGuideLine[]]
}>()

/** 手势期间的临时标注列表草稿。 */
const draft = shallowRef<readonly Twin2dMark[] | null>(null)

const shown = computed(() =>
  (draft.value ?? props.marks).filter((mark) => mark.zOrder === props.layer),
)

const viewBox = computed(() => canvasViewBox(props.canvas))

/** 当前需要显示编辑把手的单选标注。 */
const focused = computed<Twin2dMark | null>(() => {
  const picked = props.selectedIds
  if (!props.editable || picked.length !== 1) return null
  return shown.value.find((mark) => picked.includes(mark.id)) ?? null
})

/**
 * 计算当前帧生效的吸附选项。
 * @param alt 是否按住 Alt 键禁用吸附
 */
function snapOptionsOf(alt: boolean): Twin2dSnapOptions {
  return snapAtScale(props.snap, props.scale, alt)
}

/**
 * 计算当前帧缩放时使用的网格步长。
 * @param alt 是否按住 Alt 键禁用吸附
 */
function gridOf(alt: boolean): number {
  return props.snap.enabled && !alt ? props.snap.grid : 0
}

/**
 * 按指定偏移量整体平移一条标注。
 * @param mark 目标标注
 * @param dx 横向位移
 * @param dy 纵向位移
 */
function translated(mark: Twin2dMark, dx: number, dy: number): Twin2dMark {
  return {
    ...mark,
    x: mark.x + dx,
    y: mark.y + dy,
    x2: mark.x2 + dx,
    y2: mark.y2 + dy,
  }
}

/**
 * 用新标注替换列表中的同 ID 标注。
 * @param next 更新后的标注
 */
function replaced(next: Twin2dMark): readonly Twin2dMark[] {
  return props.marks.map((mark) => (mark.id === next.id ? next : mark))
}

/**
 * 获取当前拖拽过程中可参与对齐吸附的包围盒列表。
 * @param dragging 正在拖拽的标注 ID 集合
 */
function peerBoxes(dragging: ReadonlySet<string>): readonly Twin2dSnapBox[] {
  const rest = props.marks
    .filter((mark) => !dragging.has(mark.id))
    .map((mark) => markSnapBox(mark))
  return [...props.peers, ...rest]
}

/**
 * 计算批量拖拽标注后的最新列表并输出对齐参考线。
 * @param lead 作为吸附基准的主标注
 * @param ids 本次拖拽的全部标注 ID 集合
 * @param frame 当前手势帧
 */
function movedMarks(
  lead: Twin2dMark,
  ids: ReadonlySet<string>,
  frame: Twin2dGestureFrame,
): readonly Twin2dMark[] {
  const box = markSnapBox(translated(lead, frame.dx, frame.dy))
  const hit = snapNodeBox(box, peerBoxes(ids), snapOptionsOf(frame.alt))
  emit('guides', hit.guides)
  const dx = frame.dx + (hit.x - box.x)
  const dy = frame.dy + (hit.y - box.y)
  return props.marks.map((mark) =>
    ids.has(mark.id) ? translated(mark, dx, dy) : mark,
  )
}

/**
 * 计算单轴方向上的缩放结果并保证最小尺寸。
 * @param start 该轴原始起点
 * @param size 该轴原始尺寸
 * @param dir 该轴缩放方向
 * @param delta 拖拽位移
 * @param grid 网格吸附步长
 */
function resizeAxis(
  start: number,
  size: number,
  dir: number,
  delta: number,
  grid: number,
): { start: number; size: number } {
  if (dir === 0) return { start, size }
  const end = start + size
  if (dir < 0) {
    const moved = Math.min(snapValue(start + delta, grid), end - MIN_MARK_SIZE)
    return { start: moved, size: end - moved }
  }
  const moved = Math.max(snapValue(end + delta, grid), start + MIN_MARK_SIZE)
  return { start, size: moved - start }
}

/**
 * 计算八向缩放后的标注列表。
 * @param mark 被缩放的标注
 * @param dir 缩放方向向量
 * @param frame 当前手势帧
 */
function resizedMarks(
  mark: Twin2dMark,
  dir: Pt,
  frame: Twin2dGestureFrame,
): readonly Twin2dMark[] {
  const grid = gridOf(frame.alt)
  const axisX = resizeAxis(mark.x, mark.w, dir.x, frame.dx, grid)
  const axisY = resizeAxis(mark.y, mark.h, dir.y, frame.dy, grid)
  return replaced({
    ...mark,
    x: axisX.start,
    y: axisY.start,
    w: axisX.size,
    h: axisY.size,
  })
}

/**
 * 计算辅助线端点拖拽后的标注列表。
 * @param mark 被拖动的辅助线标注
 * @param index 端点索引
 * @param frame 当前手势帧
 */
function movedEndpoint(
  mark: Twin2dMark,
  index: number,
  frame: Twin2dGestureFrame,
): readonly Twin2dMark[] {
  const at = snapPoint(frame.to, snapOptionsOf(frame.alt))
  const moved =
    index === 0
      ? { ...mark, x: at.x, y: at.y }
      : { ...mark, x2: at.x, y2: at.y }
  return replaced(moved)
}

/**
 * 结束手势并按结果提交或丢弃草稿标注列表。
 * @param base 计算草稿时基于的标注列表引用
 * @param end 手势结束方式
 */
function settle(
  base: readonly Twin2dMark[] | null,
  end: Twin2dGestureEnd,
): void {
  const next = draft.value
  draft.value = null
  emit('guides', [])
  const stale = base !== props.marks
  if (end === 'cancelled' || next === null || stale) return
  emit('change', next)
}

/**
 * 启动一次标注拖拽、缩放或端点调整手势。
 * @param kind 手势类型
 * @param event 起手指针事件
 * @param compute 根据当前手势帧计算新标注列表的函数
 */
function runGesture(
  kind: Twin2dGestureSpec['kind'],
  event: PointerEvent,
  compute: (frame: Twin2dGestureFrame) => readonly Twin2dMark[],
): void {
  let base: readonly Twin2dMark[] | null = null
  /**
   * 应用单帧手势并更新本地标注草稿。
   * @param frame 当前手势帧
   */
  const step = (frame: Twin2dGestureFrame): void => {
    if (!frame.moved || (base !== null && base !== props.marks)) return
    base = props.marks
    draft.value = compute(frame)
  }
  props.startGesture({
    kind,
    event,
    onMove: step,
    onEnd: (frame, end) => {
      if (end !== 'cancelled') step(frame)
      settle(base, end)
    },
  })
}

/**
 * 解析本次拖拽涉及的标注 ID 集合。
 * @param id 被按下标注的 ID
 */
function dragSet(id: string): ReadonlySet<string> {
  const picked = props.selectedIds.includes(id)
  return new Set(picked ? props.selectedIds : [id])
}

/**
 * 处理标注按下事件，更新选中状态并启动移动手势。
 * @param mark 被按下的标注
 * @param event 指针按下事件
 */
function grab(mark: Twin2dMark, event: PointerEvent): void {
  if (!twin2dClaimPointer(event)) return
  event.preventDefault()
  const additive = event.ctrlKey || event.metaKey
  if (additive || !props.selectedIds.includes(mark.id)) {
    emit('pick', mark.id, additive)
  }
  if (additive) return
  const ids = dragSet(mark.id)
  runGesture('move', event, (frame) => movedMarks(mark, ids, frame))
}

/**
 * 启动选中标注的八向缩放手势。
 * @param dir 缩放方向向量
 * @param event 指针按下事件
 */
function startResize(dir: Pt, event: PointerEvent): void {
  const mark = focused.value
  if (mark === null) return
  runGesture('resize', event, (frame) => resizedMarks(mark, dir, frame))
}

/**
 * 启动选中辅助线的端点拖拽手势。
 * @param index 端点索引
 * @param event 指针按下事件
 */
function startEndpoint(index: number, event: PointerEvent): void {
  const mark = focused.value
  if (mark === null) return
  runGesture('endpoint', event, (frame) => movedEndpoint(mark, index, frame))
}

/**
 * 计算标注命中带的描边宽度。
 * @param mark 目标标注
 */
function hitStrokeOf(mark: Twin2dMark): number {
  return Math.max(screenToDesignPx(HIT_BAND_PX, props.scale), mark.strokeWidth)
}

/**
 * 判断标注是否支持内部区域命中。
 * @param mark 目标标注
 */
function isFilled(mark: Twin2dMark): boolean {
  return mark.kind === 'text' || (mark.kind === 'rect' && mark.fill !== '')
}
</script>

<template>
  <svg
    class="t2m-layer"
    data-test="mark-layer"
    :data-layer="layer"
    :viewBox="viewBox"
    :width="canvas.width"
    :height="canvas.height"
    aria-hidden="true"
  >
    <g v-for="mark in shown" :key="mark.id" class="t2m-item">
      <Twin2dMarkShape :mark="mark" />
      <line
        v-if="editable && mark.kind === 'line'"
        class="t2m-hit"
        data-test="mark-hit"
        :data-id="mark.id"
        :x1="mark.x"
        :y1="mark.y"
        :x2="mark.x2"
        :y2="mark.y2"
        :stroke-width="hitStrokeOf(mark)"
        @pointerdown="grab(mark, $event)"
      />
      <rect
        v-else-if="editable"
        class="t2m-hit"
        :class="{ 't2m-hit--fill': isFilled(mark) }"
        data-test="mark-hit"
        :data-id="mark.id"
        :x="mark.x"
        :y="mark.y"
        :width="mark.w"
        :height="mark.h"
        :stroke-width="hitStrokeOf(mark)"
        @pointerdown="grab(mark, $event)"
      />
    </g>
    <CanvasMarkHandles
      v-if="focused !== null"
      :mark="focused"
      :scale="scale"
      @resize="startResize"
      @endpoint="startEndpoint"
    />
  </svg>
</template>

<style scoped lang="scss">
.t2m-layer {
  position: absolute;
  inset: 0;
  overflow: visible;
  pointer-events: none;
}

.t2m-hit {
  fill: none;
  stroke: transparent;
  pointer-events: stroke;
  cursor: move;
}

.t2m-hit--fill {
  fill: transparent;
  pointer-events: all;
}
</style>
