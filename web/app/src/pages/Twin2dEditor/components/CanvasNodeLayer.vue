<script setup lang="ts">
/** @fileoverview 节点的渲染、拖动、点选与端口手势。 */
import {
  Twin2dNodeBox,
  applyNodeTransform,
  centerBoxOf,
  twin2dIconUrl,
} from '@dt/twin2d'
import type {
  Pt,
  Twin2dEndpoint,
  Twin2dIconResolver,
  Twin2dNode,
  Twin2dNodeRotation,
  Twin2dNodeStyle,
} from '@dt/twin2d'
import { computed, shallowRef } from 'vue'
import type { CSSProperties } from 'vue'

import {
  snapDragNodes,
  nodePortDots,
  rotationOf,
  withNodeRotation,
} from '../scripts/portOps'
import type { Twin2dPortDot } from '../scripts/portOps'
import { twin2dAxisLocked, twin2dClaimPointer } from '../scripts/gestureFrame'
import { snapAtScale } from '../scripts/snapping'
import type { Twin2dGuideLine, Twin2dSnapOptions } from '../scripts/snapping'
import type {
  Twin2dGestureEnd,
  Twin2dGestureFrame,
  Twin2dGestureSpec,
} from '../scripts/useCanvasPointer'
import { screenToDesignPx } from '../scripts/viewportOps'

const HAIRLINE_PX = 1 // 选中框屏幕线宽
const DOT_PX = 9 // 端口点与旋转手柄屏幕直径
const HANDLE_GAP_PX = 22 // 旋转手柄距节点上沿的屏幕距离
const NO_GUIDES: readonly Twin2dGuideLine[] = Object.freeze([]) // 空对齐参考线占位数组
const EDIT_ID_PREFIX = 'edit-' // 编辑画布节点的 DOM ID 前缀

/** 单个节点的渲染视图数据。 */
interface NodeView {
  node: Twin2dNode
  style: Twin2dNodeStyle
  picked: boolean
}

/** 节点旋转手柄的关联视图与定位坐标。 */
interface SpinHandle {
  view: NodeView
  at: Pt
}

/** 单条对齐参考线的渲染数据。 */
interface GuideView {
  key: string
  axis: Twin2dGuideLine['axis']
  style: CSSProperties
}

/** 判断指针是否命中节点轮廓并返回对应端点的函数类型。 */
type OutlineAt = (
  node: Twin2dNode,
  style: Twin2dNodeStyle,
  event: PointerEvent,
) => Twin2dEndpoint | null

const props = defineProps<{
  /** 节点实例列表。 */
  nodes: readonly Twin2dNode[]
  /** 可用的节点样式列表。 */
  nodeStyles: readonly Twin2dNodeStyle[]
  /** 当前选中的节点 ID 列表。 */
  selectedIds: readonly string[]
  /** 吸附配置参数。 */
  snap: Twin2dSnapOptions
  /** 当前视口缩放倍率。 */
  scale: number
  /** 启动一次画布手势。 */
  startGesture: (spec: Twin2dGestureSpec) => boolean
  /** 查询当前指针事件是否命中节点轮廓。 */
  outlineAt: OutlineAt
  /** 图标资源地址解析函数。 */
  resolveIcon?: Twin2dIconResolver
  /** 外部传入的附加对齐参考线。 */
  extraGuides?: readonly Twin2dGuideLine[]
}>()

const emit = defineEmits<{
  /** 选中节点时触发。 */
  pick: [id: string, additive: boolean]
  /** 手势结束时提交更新后的节点列表。 */
  change: [nodes: readonly Twin2dNode[]]
  /** 拖拽或旋转期间上报临时节点草稿。 */
  preview: [nodes: readonly Twin2dNode[] | null]
  /** 从端口或轮廓发起拉线时触发。 */
  portGrab: [nodeId: string, portId: string, event: PointerEvent, t?: number]
}>()

/** 手势期间的临时节点草稿列表。 */
const draft = shallowRef<readonly Twin2dNode[] | null>(null)

/** 草稿起手时对应的基准节点列表引用。 */
let draftBase: readonly Twin2dNode[] | null = null

/** 当前拖拽产生的对齐参考线列表。 */
const guides = shallowRef<readonly Twin2dGuideLine[]>([])

/**
 * 更新临时节点草稿并向外通知预览变化。
 * @param next 最新节点草稿列表，为空时恢复正式数据
 */
function setDraft(next: readonly Twin2dNode[] | null): void {
  if (draft.value === next) return
  draftBase = next === null ? null : props.nodes
  draft.value = next
  emit('preview', next)
}

const styleMap = computed<ReadonlyMap<string, Twin2dNodeStyle>>(
  () => new Map(props.nodeStyles.map((style) => [style.id, style])),
)

const nodes = computed<readonly Twin2dNode[]>(() => draft.value ?? props.nodes)

const views = computed<readonly NodeView[]>(() => {
  const styles = styleMap.value
  const picked = new Set(props.selectedIds)
  const rows: NodeView[] = []
  for (const node of nodes.value) {
    const style = styles.get(node.styleId)
    if (style === undefined) continue
    rows.push({ node, style, picked: picked.has(node.id) })
  }
  return rows
})

/** 选中节点上显示的连接端口点列表。 */
const portDots = computed<readonly Twin2dPortDot[]>(() =>
  views.value
    .filter((view) => view.picked)
    .flatMap((view) => nodePortDots(view.node, view.style)),
)

/** 单选节点时显示的旋转手柄信息。 */
const spin = computed<SpinHandle | null>(() => {
  if (props.selectedIds.length !== 1) return null
  const view = views.value.find((item) => item.picked)
  if (view === undefined) return null
  const box = centerBoxOf(view.node, view.style.size)
  const gap = screenToDesignPx(HANDLE_GAP_PX, props.scale)
  const at = applyNodeTransform(
    { x: box.x, y: box.y - box.h / 2 - gap },
    view.node,
    view.style.size,
  )
  return { view, at }
})

/** 生效的图标资源地址解析器。 */
const iconResolver = computed<Twin2dIconResolver>(
  () => props.resolveIcon ?? twin2dIconUrl,
)

/** 选中框与手柄尺寸相关的 CSS 变量。 */
const chromeVars = computed<CSSProperties>(() => ({
  '--t2e-hair': `${screenToDesignPx(HAIRLINE_PX, props.scale)}px`,
  '--t2e-dot': `${screenToDesignPx(DOT_PX, props.scale)}px`,
}))

/** 合并后的对齐参考线渲染列表。 */
const guideLines = computed<readonly GuideView[]>(() =>
  [...guides.value, ...(props.extraGuides ?? NO_GUIDES)].map((guide) => ({
    key: `${guide.axis}:${guide.at}`,
    axis: guide.axis,
    style:
      guide.axis === 'x' ? { left: `${guide.at}px` } : { top: `${guide.at}px` },
  })),
)

/**
 * 将设计坐标转换为浮标定位样式。
 * @param at 目标设计坐标
 */
function atStyle(at: Pt): CSSProperties {
  return { left: `${at.x}px`, top: `${at.y}px` }
}

/**
 * 计算当前手势帧对应的吸附配置。
 * @param frame 当前手势帧
 */
function snapOf(frame: Twin2dGestureFrame): Twin2dSnapOptions {
  return snapAtScale(props.snap, props.scale, frame.alt)
}

/**
 * 结束当前节点拖拽或旋转手势并按结果提交草稿。
 * @param end 手势结束方式
 */
function endGesture(end: Twin2dGestureEnd): void {
  const next = draft.value
  const stale = draftBase !== props.nodes
  setDraft(null)
  guides.value = []
  if (next !== null && end !== 'cancelled' && !stale) emit('change', next)
}

/**
 * 根据当前手势帧更新拖拽节点草稿与对齐参考线。
 * @param leadId 作为吸附基准的主节点 ID
 * @param ids 本次共同移动的节点 ID 列表
 * @param frame 当前手势帧
 */
function dragTo(
  leadId: string,
  ids: readonly string[],
  frame: Twin2dGestureFrame,
): void {
  if (!frame.moved) return
  const move = snapDragNodes(
    props.nodes,
    styleMap.value,
    { ids, leadId, ...twin2dAxisLocked(frame) },
    snapOf(frame),
  )
  setDraft(move.nodes === props.nodes ? null : move.nodes)
  guides.value = move.guides
}

/**
 * 启动一次节点移动手势。
 * @param leadId 被按下的主节点 ID
 * @param ids 本次共同移动的节点 ID 列表
 * @param event 起手指针事件
 * @param collapse 松手未移动时是否收窄为单选
 */
function startMove(
  leadId: string,
  ids: readonly string[],
  event: PointerEvent,
  collapse: boolean,
): void {
  props.startGesture({
    kind: 'move',
    event,
    onMove: (frame) => {
      dragTo(leadId, ids, frame)
    },
    onEnd: (frame, end) => {
      endGesture(end)
      if (collapse && !frame.moved) emit('pick', leadId, false)
    },
  })
}

/**
 * 根据当前手势帧更新节点旋转角度草稿。
 * @param id 正在旋转的节点 ID
 * @param base 起手时的节点旋转状态
 * @param center 节点旋转中心坐标
 * @param frame 当前手势帧
 */
function spinTo(
  id: string,
  base: Twin2dNodeRotation,
  center: Pt,
  frame: Twin2dGestureFrame,
): void {
  if (!frame.moved) return
  const turn = rotationOf(base, center, frame.from, frame.to)
  const next = withNodeRotation(props.nodes, id, turn)
  setDraft(next === props.nodes ? null : next)
}

/**
 * 启动一次节点旋转手势。
 * @param handle 旋转手柄信息
 * @param event 起手指针事件
 */
function startSpin(handle: SpinHandle, event: PointerEvent): void {
  if (!twin2dClaimPointer(event)) return
  const box = centerBoxOf(handle.view.node, handle.view.style.size)
  const center: Pt = { x: box.x, y: box.y }
  const base = handle.view.node.rotate
  const id = handle.view.node.id
  props.startGesture({
    kind: 'resize',
    event,
    onMove: (frame) => {
      spinTo(id, base, center, frame)
    },
    onEnd: (_frame, end) => {
      endGesture(end)
    },
  })
}

/**
 * 处理端口点按下事件并通知上层发起连线。
 * @param dot 被按下的端口点信息
 * @param event 起手指针事件
 */
function onPortDown(dot: Twin2dPortDot, event: PointerEvent): void {
  if (!twin2dClaimPointer(event)) return
  emit('portGrab', dot.nodeId, dot.portId, event)
}

/**
 * 处理节点按下事件，按场景触发选中、轮廓拉线或拖动。
 * @param view 被按下的节点视图
 * @param event 起手指针事件
 */
function onNodeDown(view: NodeView, event: PointerEvent): void {
  if (!twin2dClaimPointer(event)) return
  const id = view.node.id
  if (event.ctrlKey || event.metaKey) {
    emit('pick', id, true)
    return
  }
  const end = props.outlineAt(view.node, view.style, event)
  if (end !== null) {
    emit('portGrab', id, end.portId, event, end.t ?? undefined)
    return
  }
  const inPick = props.selectedIds.includes(id)
  if (!inPick) emit('pick', id, false)
  startMove(id, inPick ? props.selectedIds : [id], event, inPick)
}

/**
 * 根据指针悬停位置更新节点的轮廓可连线标记。
 * @param view 悬停的节点视图
 * @param event 指针移动事件
 */
function onNodeHover(view: NodeView, event: PointerEvent): void {
  if (!(event.currentTarget instanceof Element)) return
  const hit =
    !event.ctrlKey &&
    !event.metaKey &&
    props.outlineAt(view.node, view.style, event) !== null
  event.currentTarget.toggleAttribute('data-connect-outline', hit)
}
</script>

<template>
  <div class="t2e-nodes" data-test="node-layer" :style="chromeVars">
    <div class="t2e-node-boxes" data-test="node-boxes">
      <Twin2dNodeBox
        v-for="view in views"
        :key="view.node.id"
        class="t2e-node"
        :class="{ 't2e-node--picked': view.picked }"
        :node="view.node"
        :node-style="view.style"
        :id-prefix="`${EDIT_ID_PREFIX}${view.node.id}`"
        :resolve-icon="iconResolver"
        @pointerdown="onNodeDown(view, $event)"
        @pointermove="onNodeHover(view, $event)"
      />
    </div>
    <span
      v-for="guide in guideLines"
      :key="guide.key"
      class="t2e-guide"
      :class="`t2e-guide--${guide.axis}`"
      data-test="node-guide"
      :style="guide.style"
    />
    <span
      v-for="dot in portDots"
      :key="dot.key"
      class="t2e-port"
      data-test="node-port"
      :data-id="dot.portId"
      :data-node="dot.nodeId"
      :data-side="dot.side"
      :style="atStyle(dot.at)"
      :title="dot.name"
      @pointerdown="onPortDown(dot, $event)"
    />
    <span
      v-if="spin !== null"
      class="t2e-spin"
      data-test="node-rotate"
      :data-id="spin.view.node.id"
      :style="atStyle(spin.at)"
      title="旋转"
      @pointerdown="startSpin(spin, $event)"
    />
  </div>
</template>

<style scoped lang="scss">
.t2e-nodes {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.t2e-node-boxes {
  position: absolute;
  inset: 0;
  isolation: isolate;
  pointer-events: none;
}

.t2e-node {
  pointer-events: auto;
  cursor: move;

  &[data-connect-outline] {
    cursor: crosshair;
  }
  user-select: none;
}

.t2e-node :deep(*) {
  pointer-events: none;
}

.t2e-node--picked {
  outline: var(--t2e-hair) solid var(--accent-primary);
}

.t2e-guide {
  position: absolute;
  pointer-events: none;
}

.t2e-guide--x {
  top: 0;
  bottom: 0;
  width: var(--t2e-hair);
  background: repeating-linear-gradient(
    to bottom,
    var(--accent-primary) 0 3px,
    transparent 3px 6px
  );
}

.t2e-guide--y {
  right: 0;
  left: 0;
  height: var(--t2e-hair);
  background: repeating-linear-gradient(
    to right,
    var(--accent-primary) 0 3px,
    transparent 3px 6px
  );
}

.t2e-port,
.t2e-spin {
  position: absolute;
  width: var(--t2e-dot);
  height: var(--t2e-dot);
  border: var(--t2e-hair) solid var(--accent-primary);
  border-radius: 50%;
  background: var(--surface-base);
  pointer-events: auto;
  transform: translate(-50%, -50%);
}

.t2e-port {
  cursor: crosshair;
}

.t2e-spin {
  cursor: grab;
  background: var(--accent-primary);
}
</style>
