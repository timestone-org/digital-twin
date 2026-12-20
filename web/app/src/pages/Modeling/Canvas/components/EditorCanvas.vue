<script setup lang="ts">
/** @fileoverview 建模流程图编辑画布，提供平移缩放、拖拽、框选、连线、吸附、拖入放置与右键交互。 */
import type {
  ModelingGraph,
  ModelingObservationKind,
  ModelingOperator,
} from '@dt/contracts'
import { computed, nextTick, ref, watch } from 'vue'

import { useCanvasPaletteDrop } from '../scripts/useCanvasPaletteDrop'
import {
  ghostStyleOf,
  guideStylesOf,
  marqueeStyleOf,
} from '../scripts/overlayStyles'
import { useCanvasPlacement } from '../scripts/useCanvasPlacement'
import type { NodeRuntime } from '../scripts/nodeState'
import { EMPTY_RUNTIME } from '../scripts/nodeState'
import { openPortsOf } from '../scripts/openPorts'
import type { WireEnd } from '../scripts/portHits'
import { NODE_ID_ATTR, portHitOf } from '../scripts/portHits'
import type { DrawnEdge } from '../scripts/edgeCurve'
import { useCanvasPointer } from '../scripts/useCanvasPointer'
import type { CanvasPoint, FitOptions } from '../scripts/useCanvasViewport'
import { useCanvasViewport } from '../scripts/useCanvasViewport'
import {
  dropEndOf,
  existingIncomingEdge,
  orderEnds,
  replaceVerdictOf,
  verdictOf,
} from '../scripts/useCanvasWiring'
import type { LayoutSizes } from '../scripts/useCanvasActions'
import { useNodeAnchors } from '../scripts/useNodeAnchors'

import CanvasToolbar from './CanvasToolbar.vue'
import EdgeLayer from './EdgeLayer.vue'
import CanvasObserverCard from './CanvasObserverCard.vue'
import { observerSource, observerStatus } from '../scripts/observerCanvasState'
import type { ObserverCanvasState } from '../scripts/observerCanvasState'
import { observerWire } from '../scripts/observerWire'
import { observationSources } from '../scripts/observerCatalog'
import { inputLabelsFor, modelTargetFor } from '../scripts/nodeCardConfig'
import ModelingNode from './ModelingNode.vue'

/** 右键落在了什么上：一张卡片、一条线，或者空白处。 */
type MenuTarget = { nodeId: string | null; edgeId: string | null }

const props = defineProps<{
  graph: ModelingGraph
  operators: ReadonlyMap<string, ModelingOperator>
  runtime: ReadonlyMap<string, NodeRuntime>
  selection: { nodes: readonly string[]; edges: readonly string[] }
  isReadonly: boolean
  isSnapping: boolean
  observerState?: ObserverCanvasState | undefined
}>()

const emit = defineEmits<{
  pickNode: [id: string, isAdditive: boolean]
  pickEdge: [id: string]
  pickNothing: []
  boxSelect: [ids: readonly string[]]
  moveNodes: [moves: ReadonlyMap<string, CanvasPoint>]
  connect: [out: WireEnd, into: WireEnd]
  replaceEdge: [oldEdgeId: string, out: WireEnd, into: WireEnd]
  reject: [reason: string]
  removeEdge: [id: string]
  openConfig: [id: string]
  openResult: [id: string]
  dropOperator: [code: string, at: CanvasPoint]
  dropObserver: [
    kind: ModelingObservationKind,
    at: CanvasPoint,
    sourceNodeId?: string,
    sourcePort?: string,
  ]
  openMenu: [at: { x: number; y: number }, on: MenuTarget]
  autoLayout: []
  observe: [node: string, port: string, existing?: string]
  observerVisibility: [id: string, visible: boolean]
  removeObservation: [id: string]
  retryObservation: [source: string]
  toggleSnap: []
}>()

const ZOOM_RATIO = 1.25 // 单次缩放按键倍率
const TOOLBAR_BOTTOM_INSET = 56 // 底部悬浮工具栏预留安全留白像素

const host = ref<HTMLElement | null>(null)
const view = useCanvasViewport(host)
const anchors = useNodeAnchors()
const { drift, guides, moveBy, movedTo, inBox, anchorAt, placeOf } =
  useCanvasPlacement(anchors, {
    graph: () => props.graph,
    operators: () => props.operators,
    snapping: () => props.isSnapping,
    zoom: () => view.viewport.zoom,
  })
const { dropAt, onDragOver, onDrop } = useCanvasPaletteDrop(
  props,
  view.toCanvas,
  {
    operator: (code, at) => emit('dropOperator', code, at),
    observer: (kind, at, ...source) =>
      emit('dropObserver', kind, at, ...source),
  },
)

const pointer = useCanvasPointer(view.toCanvas, {
  onPan: view.pan,
  onDragMove: (ids, delta) => moveBy(ids, delta),
  onDragEnd: (ids) => {
    emit('moveNodes', movedTo(ids))
    drift.value = new Map()
    guides.value = []
  },
  onMarquee: (from, to) => emit('boxSelect', inBox(from, to)),
  onWire: (from, target) => wire(from, target),
})

const gesture = computed(() => pointer.gesture.value)
const selectedNodes = computed(() => new Set(props.selection.nodes))
const wiringFrom = computed<WireEnd | null>(() =>
  gesture.value.kind === 'wiring' ? gesture.value.from : null,
)
const openPorts = computed(() =>
  openPortsOf(props.graph, props.operators, wiringFrom.value),
)
const sources = computed(() => observationSources(props.observerState?.check))
const edges = computed<DrawnEdge[]>(() =>
  props.graph.edges.flatMap((edge) => {
    const from = anchorAt(edge.from_node, edge.from_port, 'out')
    const to = anchorAt(edge.to_node, edge.to_port, 'in')
    return from === null || to === null ? [] : [{ id: edge.id, from, to }]
  }),
)
const observationEdges = computed(() =>
  (props.graph.observations ?? []).flatMap((item) => {
    const from = anchorAt(item.source_node, item.source_port, 'out'),
      to = anchorAt(item.id, 'observe', 'in')
    return from && to ? [{ id: item.id, from, to }] : []
  }),
)
const pending = computed<DrawnEdge | null>(() => {
  const from = wiringFrom.value
  if (from === null || gesture.value.kind !== 'wiring') return null
  const at = anchorAt(from.node, from.port, from.side)
  return at === null ? null : { id: 'pending', from: at, to: gesture.value.to }
})

/**
 * 判断指定节点对应的观察状态是否已过期。
 * @param nodeId 节点标识
 */
function isNodeStale(nodeId: string): boolean {
  const state = props.observerState
  if (!state) return false
  return state.staleNodeIds ? state.staleNodeIds.has(nodeId) : state.isStale
}

/**
 * 校验并尝试用新连接替换已有入边。
 * @param existingId 已有连线标识
 * @param out 新连接的起点端口
 * @param into 新连接的终点端口
 * @param sameOrigin 是否与已有连线同源
 */
function tryReplaceEdge(
  existingId: string,
  out: WireEnd,
  into: WireEnd,
  sameOrigin: boolean,
): void {
  if (sameOrigin) return
  const replace = replaceVerdictOf(props.graph, props.operators, out, into)
  if (!replace.ok) return emit('reject', replace.reason)
  emit('replaceEdge', existingId, out, into)
}

/**
 * 处理连线释放后的目标判定与连接派发。
 * @param from 连线起点端口
 * @param target 释放时命中的页面元素
 */
function wire(from: WireEnd, target: HTMLElement | null): void {
  const attempt = observerWire(props.graph, sources.value, from, target)
  if (attempt) {
    if ('reason' in attempt) emit('reject', attempt.reason)
    else emit('observe', attempt.node, attempt.port, attempt.existing)
    return
  }
  const directHit = portHitOf(target)
  const hit = directHit ?? dropEndOf(props.graph, props.operators, from, target)
  if (hit === null) return
  const ends = orderEnds(from, hit)
  if (ends === null) {
    return emit(
      'reject',
      '仅支持连接输出端口与输入端口，不能连接两个同类型端口。',
    )
  }
  const existing = directHit
    ? existingIncomingEdge(props.graph, ends.into)
    : undefined
  if (existing !== undefined) {
    const sameOrigin =
      existing.from_node === ends.out.node &&
      existing.from_port === ends.out.port
    return tryReplaceEdge(existing.id, ends.out, ends.into, sameOrigin)
  }
  const verdict = verdictOf(props.graph, props.operators, ends.out, ends.into)
  if (!verdict.ok) return emit('reject', verdict.reason)
  emit('connect', ends.out, ends.into)
}

/**
 * 处理节点或观察卡片的指针按下交互，区分连线与选中拖拽。
 * @param event 指针事件
 * @param id 节点或观察卡片标识
 */
function onNodeDown(event: PointerEvent, id: string): void {
  if (event.button !== 0) return
  const hit = portHitOf(
    event.target instanceof HTMLElement ? event.target : null,
  )
  if (hit !== null) {
    if (props.isReadonly) return
    return pointer.startWiring(event, hit)
  }
  emit('pickNode', id, event.shiftKey || event.metaKey || event.ctrlKey)
  if (props.isReadonly) return
  const ids = selectedNodes.value.has(id) ? props.selection.nodes : [id]
  pointer.startDrag(event, ids)
}

/**
 * 处理画布空白处的指针按下交互，区分平移与框选。
 * @param event 指针事件
 */
function onSurfaceDown(event: PointerEvent): void {
  if (event.button !== 0 && event.button !== 1) return
  emit('pickNothing')
  if (event.button === 1 || event.altKey) return pointer.startPan(event)
  if (props.isReadonly) return pointer.startPan(event)
  pointer.startMarquee(event)
}

/**
 * 阻止默认菜单并向外派发画布右键菜单事件。
 * @param event 鼠标事件
 * @param on 右键命中的目标信息
 */
function onMenu(event: MouseEvent, on: MenuTarget): void {
  event.preventDefault()
  emit('openMenu', { x: event.clientX, y: event.clientY }, on)
}

/**
 * 获取指定节点的运行态信息，缺失时返回空状态。
 * @param id 节点标识
 */
function runtimeOf(id: string): NodeRuntime {
  return props.runtime.get(id) ?? EMPTY_RUNTIME
}

/**
 * 绑定或解绑节点对应的容器引用。
 * @param id 节点标识
 * @param target 模板引用传入的目标对象
 */
function bindNode(id: string, target: unknown): void {
  anchors.bind(id, target instanceof Element ? target : null)
}

const marqueeStyle = computed(() => {
  const current = gesture.value
  if (current.kind !== 'marquee') return {}
  return marqueeStyleOf(view.viewport, current.from, current.to)
})

const guideStyles = computed(() => guideStylesOf(view.viewport, guides.value))

const ghostStyle = computed(() => {
  const at = dropAt.value
  return at === null ? {} : ghostStyleOf(view.viewport, at, at.size)
})

/**
 * 计算指定节点在画布上的叠放层级。
 * @param id 节点标识
 */
function layerOf(id: string): number {
  if (drift.value.has(id)) return 3
  return selectedNodes.value.has(id) ? 2 : 1
}

/**
 * 调整视口以完整展示当前画布中的全部节点。
 * @param sizes 可选的节点尺寸映射
 * @param options 视图适配选项
 */
function fitAll(sizes?: LayoutSizes, options?: FitOptions): void {
  const rects = anchors.rectsOf(props.graph)
  view.fit(
    sizes ? rects.map((rect) => ({ ...rect, ...sizes.get(rect.id) })) : rects,
    { bottomInset: TOOLBAR_BOTTOM_INSET, ...options },
  )
}

/** 采集当前画布中所有节点的渲染尺寸。 */
async function layoutSizes(): Promise<LayoutSizes> {
  await nextTick()
  const sizes = new Map(anchors.sizes)
  for (const element of host.value?.querySelectorAll<HTMLElement>(
    '[data-node-id]',
  ) ?? []) {
    const id = element.getAttribute(NODE_ID_ATTR)
    const width = element.offsetWidth,
      height = element.offsetHeight
    if (id && width && height) sizes.set(id, { width, height })
  }
  return sizes
}

/**
 * 将视口聚焦到指定节点。
 * @param id 节点标识
 */
function focusNode(id: string): void {
  const rect = anchors.rectsOf(props.graph).find((item) => item.id === id)
  if (rect !== undefined) view.focus(rect)
}

watch(host, () => view.observe())

defineExpose({
  fit: fitAll,
  focusNode,
  /** 各卡片的矩形与尺寸信息。 */
  rects: () => anchors.rectsOf(props.graph),
  sizes: () => anchors.sizes,
  layoutOperators: () => props.operators,
  layoutSizes,
  isInteracting: () => gesture.value.kind !== 'idle',
  /** 当前视口中心对应的画布坐标。 */
  center: (): CanvasPoint => {
    const box = host.value?.getBoundingClientRect()
    return view.toCanvas(
      (box?.left ?? 0) + (box?.width ?? 0) / 2,
      (box?.top ?? 0) + (box?.height ?? 0) / 2,
    )
  },
})
</script>

<template>
  <div
    ref="host"
    class="dt-ml-canvas"
    @pointerdown.self="onSurfaceDown"
    @contextmenu.self="onMenu($event, { nodeId: null, edgeId: null })"
    @wheel.prevent="view.zoomAt($event.clientX, $event.clientY, $event.deltaY)"
    @dragover="onDragOver"
    @dragleave="dropAt = null"
    @drop="onDrop"
  >
    <div
      class="dt-ml-canvas__world"
      :style="{
        transform: `translate(${view.viewport.left}px, ${view.viewport.top}px) scale(${view.viewport.zoom})`,
      }"
    >
      <EdgeLayer
        :edges="edges"
        :pending="pending"
        :observations="observationEdges"
        :selected-ids="props.selection.edges"
        :is-readonly="props.isReadonly"
        @pick="(id) => emit('pickEdge', id)"
        @remove="(id) => emit('removeEdge', id)"
        @menu="(id, at) => emit('openMenu', at, { nodeId: null, edgeId: id })"
      />
      <div
        v-for="node in props.graph.nodes"
        :key="node.id"
        :ref="(element) => bindNode(node.id, element)"
        class="dt-ml-canvas__node"
        :style="{
          left: `${placeOf(node.id, node.position).left}px`,
          top: `${placeOf(node.id, node.position).top}px`,
          zIndex: layerOf(node.id),
        }"
        v-bind="{ [NODE_ID_ATTR]: node.id }"
        @pointerdown="onNodeDown($event, node.id)"
        @contextmenu="onMenu($event, { nodeId: node.id, edgeId: null })"
      >
        <ModelingNode
          :node="node"
          :spec="props.operators.get(node.operator)"
          :runtime="runtimeOf(node.id)"
          :is-stale="isNodeStale(node.id)"
          :input-labels="inputLabelsFor(node.id, graph, operators)"
          :target-hint="modelTargetFor(node.id, graph)"
          :is-selected="selectedNodes.has(node.id)"
          :is-readonly="props.isReadonly"
          :open-ports="openPorts.get(node.id) ?? null"
          @observe="(port) => emit('observe', node.id, port)"
          @open-config="emit('openConfig', node.id)"
          @open-result="emit('openResult', node.id)"
        />
      </div>
      <div
        v-for="item in graph.observations"
        :key="item.id"
        :ref="(element) => bindNode(item.id, element)"
        class="dt-ml-canvas__node"
        :data-node-id="item.id"
        :style="{
          left: placeOf(item.id, item.position).left + 'px',
          top: placeOf(item.id, item.position).top + 'px',
          zIndex: layerOf(item.id),
        }"
        @pointerdown="onNodeDown($event, item.id)"
      >
        <CanvasObserverCard
          :observation="item"
          :detail="runtimeOf(item.source_node).detail"
          :source-name="observerSource(item, graph.nodes, operators)"
          :run-label="observerState?.runLabel ?? ''"
          :status-text="
            observerStatus(item, runtimeOf(item.source_node), observerState)
          "
          :has-read-error="observerState?.errors.has(item.source_node) ?? false"
          :is-readonly="isReadonly"
          :is-selected="selectedNodes.has(item.id)"
          :can-wire="
            wiringFrom?.side === 'out' &&
            sources.permits(wiringFrom.node, wiringFrom.port, item.kind)
          "
          @edit="emit('observe', item.source_node, item.source_port, item.id)"
          @remove="emit('removeObservation', item.id)"
          @retry="emit('retryObservation', item.source_node)"
          @visibility="(v) => emit('observerVisibility', item.id, v)"
        />
      </div>
    </div>
    <div
      v-if="gesture.kind === 'marquee'"
      class="dt-ml-canvas__marquee"
      :style="marqueeStyle"
    />
    <div
      v-if="dropAt !== null"
      class="dt-ml-canvas__ghost"
      :style="ghostStyle"
    />
    <div
      v-for="line in guideStyles"
      :key="line.key"
      class="dt-ml-canvas__guide"
      :class="
        line.isVertical ? 'dt-ml-canvas__guide--v' : 'dt-ml-canvas__guide--h'
      "
      :style="line.style"
    />
    <CanvasToolbar
      :zoom="view.viewport.zoom"
      :is-snapping="props.isSnapping"
      :is-readonly="props.isReadonly"
      :has-nodes="props.graph.nodes.length > 0"
      @zoom-in="view.zoomTo(view.viewport.zoom * ZOOM_RATIO)"
      @zoom-out="view.zoomTo(view.viewport.zoom / ZOOM_RATIO)"
      @reset-zoom="view.zoomTo(1)"
      @fit="fitAll"
      @auto-layout="emit('autoLayout')"
      @toggle-snap="emit('toggleSnap')"
    />
  </div>
</template>

<style scoped lang="scss">
.dt-ml-canvas {
  position: relative;
  overflow: hidden;
  width: 100%;
  height: 100%;
  background: var(--surface-sunken);
  background-image: radial-gradient(var(--border-subtle) 1px, transparent 1px);
  background-size: 16px 16px;
  touch-action: none;

  &__world {
    position: absolute;
    top: 0;
    left: 0;
    transform-origin: 0 0;
  }

  &__node {
    position: absolute;
  }

  &__marquee {
    position: absolute;
    border: 1px solid var(--accent-primary);
    background: rgba(var(--accent-primary-rgb), 0.12);
    pointer-events: none;
  }

  &__ghost {
    position: absolute;
    border: 1px dashed var(--accent-primary);
    border-radius: var(--radius-md);
    background: rgba(var(--accent-primary-rgb), 0.1);
    pointer-events: none;
  }

  &__guide {
    position: absolute;
    z-index: 1;
    pointer-events: none;

    &--v {
      top: 0;
      bottom: 0;
      border-left: 1px dashed var(--state-warning);
    }

    &--h {
      right: 0;
      left: 0;
      border-top: 1px dashed var(--state-warning);
    }
  }
}
</style>
