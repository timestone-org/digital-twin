<script setup lang="ts">
/**
 * @fileoverview 编辑器画布装配层，编排标注、连线、节点与交互辅助层，并汇总选择状态与配置变更。
 */
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_EDGE_PRESETS,
  uniqueBy,
} from '@dt/twin2d'
import type {
  Pt,
  Twin2dConfig,
  Twin2dEdge,
  Twin2dEndpoint,
  Twin2dMark,
  Twin2dNode,
  Twin2dNodeStyle,
  Twin2dWaypoint,
} from '@dt/twin2d'
import { computed, ref, shallowRef } from 'vue'

import { addEdge } from '../scripts/edgeOps'
import { markSnapBox, nodeSnapBox, pointsBox } from '../scripts/entityBoxes'
import type { Twin2dEntityBox } from '../scripts/entityBoxes'
import type {
  Twin2dEditorSelection,
  Twin2dPickKind,
} from '../scripts/editorSelection'
import { addNode } from '../scripts/nodeOps'
import { twin2dDropPoint, twin2dNodeSeed } from '../scripts/paletteDrag'
import { TWIN_2D_DEFAULT_SNAP } from '../scripts/snapping'
import type { Twin2dGuideLine, Twin2dSnapBox } from '../scripts/snapping'
import { screenToDesignPx } from '../scripts/viewportOps'
import { edgePolyline, grabOutline } from '../scripts/waypointOps'
import CanvasConnectPreview from './CanvasConnectPreview.vue'
import CanvasEdgeHandles from './CanvasEdgeHandles.vue'
import CanvasEdgeLayer from './CanvasEdgeLayer.vue'
import CanvasMarkLayer from './CanvasMarkLayer.vue'
import CanvasMarquee from './CanvasMarquee.vue'
import CanvasNodeLayer from './CanvasNodeLayer.vue'
import EditorCanvas from './EditorCanvas.vue'

/** 从端口或轮廓发起拉线预览的起手信息。 */
interface PortGrab {
  nodeId: string
  portId: string
  event: PointerEvent
  t?: number | undefined
}

const props = withDefaults(
  defineProps<{
    /** 当前完整的 2D 孪生配置。 */
    config: Twin2dConfig
    /** 编辑器共享的实体选中状态。 */
    selection: Twin2dEditorSelection
    /** 触发适应视口取景的递增信号。 */
    fitRequest?: number
  }>(),
  { fitRequest: 0 },
)

const emit = defineEmits<{
  /** 提交变更后的完整 2D 孪生配置。 */
  change: [config: Twin2dConfig]
}>()

/** 传递给视口容器的适应请求计数。 */
const fitAt = computed(() => props.fitRequest)

/** 当前拉线预览手势的起手信息。 */
const portGrab = shallowRef<PortGrab | null>(null)

/** 触发框选手势的画布空白按下事件。 */
const marqueeSource = shallowRef<PointerEvent | null>(null)

/** 连线把手拖拽期间的临时连线草稿。 */
const edgeDraft = shallowRef<Twin2dEdge | null>(null)

/** 节点拖拽期间的临时节点草稿列表。 */
const nodeDraft = shallowRef<readonly Twin2dNode[] | null>(null)

/** 标注层拖拽产生的对齐参考线列表。 */
const markGuides = shallowRef<readonly Twin2dGuideLine[]>([])

const nodeStyles = computed<readonly Twin2dNodeStyle[]>(() =>
  uniqueBy(
    [...props.config.styles, ...TWIN_2D_BUILTIN_NODE_STYLES],
    (style) => style.id,
  ),
)

const edgeStyles = computed(() =>
  uniqueBy(
    [...props.config.edgeStyles, ...TWIN_2D_EDGE_PRESETS],
    (style) => style.id,
  ),
)

/** 当前画布的默认吸附配置。 */
const snap = computed(() => ({
  ...TWIN_2D_DEFAULT_SNAP,
  grid: props.config.canvas.grid,
}))

const nodeIds = computed(() => props.selection.idsOf('nodes'))
const edgeIds = computed(() => props.selection.idsOf('edges'))
const markIds = computed(() => props.selection.idsOf('marks'))

/** 连线层当前用于绘制的节点列表。 */
const shownNodes = computed<readonly Twin2dNode[]>(
  () => nodeDraft.value ?? props.config.nodes,
)

/** 连线层当前用于绘制的连线列表。 */
const shownEdges = computed<readonly Twin2dEdge[]>(() => {
  const draft = edgeDraft.value
  if (draft === null) return props.config.edges
  return props.config.edges.map((edge) => (edge.id === draft.id ? draft : edge))
})

/** 当前需要显示编辑把手的单选连线。 */
const focusedEdge = computed<Twin2dEdge | null>(() => {
  const ids = edgeIds.value
  if (ids.length !== 1) return null
  return props.config.edges.find((edge) => edge.id === ids[0]) ?? null
})

/**
 * 计算指定连线在画布上的折线点序列。
 * @param edge 连线实例
 */
function edgeLineOf(edge: Twin2dEdge): readonly Pt[] {
  return edgePolyline(
    edge,
    props.config.nodes,
    nodeStyles.value,
    edgeStyles.value,
  )
}

/** 参与框选命中与标注对齐的实体包围盒列表。 */
const entityBoxes = computed<readonly Twin2dEntityBox[]>(() => {
  const styles = new Map(nodeStyles.value.map((style) => [style.id, style]))
  const boxes: Twin2dEntityBox[] = []
  for (const node of props.config.nodes) {
    const style = styles.get(node.styleId)
    if (style === undefined) continue
    boxes.push({ kind: 'nodes', id: node.id, box: nodeSnapBox(node, style) })
  }
  for (const edge of props.config.edges) {
    const box = pointsBox(edgeLineOf(edge))
    if (box !== null) boxes.push({ kind: 'edges', id: edge.id, box })
  }
  for (const mark of props.config.marks) {
    boxes.push({ kind: 'marks', id: mark.id, box: markSnapBox(mark) })
  }
  return boxes
})

/** 供标注层对齐吸附使用的节点包围盒列表。 */
const nodeBoxes = computed<readonly Twin2dSnapBox[]>(() =>
  entityBoxes.value
    .filter((entry) => entry.kind === 'nodes')
    .map((entry) => entry.box),
)

/**
 * 更新指定类别实体的选中状态。
 * @param kind 实体类别
 * @param id 实体 ID
 * @param additive 是否为增量多选
 */
function pick(kind: Twin2dPickKind, id: string, additive: boolean): void {
  if (additive) props.selection.toggle(kind, id)
  else props.selection.select(kind, id)
}

/**
 * 选中指定节点。
 * @param id 节点 ID
 * @param additive 是否为增量多选
 */
function pickNode(id: string, additive: boolean): void {
  pick('nodes', id, additive)
}

/**
 * 选中指定标注。
 * @param id 标注 ID
 * @param additive 是否为增量多选
 */
function pickMark(id: string, additive: boolean): void {
  pick('marks', id, additive)
}

/**
 * 根据点击事件选中指定连线。
 * @param edgeId 连线 ID
 * @param event 指针按下事件
 */
function pickEdge(edgeId: string, event: PointerEvent): void {
  pick('edges', edgeId, event.ctrlKey || event.metaKey)
}

/**
 * 提交更新后的节点列表。
 * @param nodes 最新节点列表
 */
function commitNodes(nodes: readonly Twin2dNode[]): void {
  emit('change', { ...props.config, nodes })
}

/**
 * 提交更新后的标注列表。
 * @param marks 最新标注列表
 */
function commitMarks(marks: readonly Twin2dMark[]): void {
  emit('change', { ...props.config, marks })
}

/**
 * 提交更新后的连线列表。
 * @param edges 最新连线列表
 */
function commitEdges(edges: readonly Twin2dEdge[]): void {
  emit('change', { ...props.config, edges })
}

/**
 * 替换并提交单条连线的变更。
 * @param next 更新后的连线实例
 */
function commitEdge(next: Twin2dEdge): void {
  commitEdges(
    props.config.edges.map((edge) => (edge.id === next.id ? next : edge)),
  )
}

/**
 * 提交指定连线插入拐点后的拐点列表。
 * @param edgeId 连线 ID
 * @param waypoints 更新后的拐点列表
 */
function insertWaypoints(
  edgeId: string,
  waypoints: readonly Twin2dWaypoint[],
): void {
  const edge = props.config.edges.find((item) => item.id === edgeId)
  if (edge === undefined) return
  commitEdge({ ...edge, waypoints })
}

/**
 * 在起止端点间创建新连线并切换选中到该连线。
 * @param from 起始端点
 * @param to 目标端点
 */
function connect(from: Twin2dEndpoint, to: Twin2dEndpoint): void {
  const styleId = edgeStyles.value[0]?.id ?? ''
  const added = addEdge(props.config, { styleId, from, to })
  if (added.id === null) return
  emit('change', added.config)
  props.selection.select('edges', added.id)
}

/**
 * 在画布指定位置根据拖入样式创建新节点并选中。
 * @param styleId 拖入的样式 ID
 * @param at 放置的设计坐标
 */
function dropStyle(styleId: string, at: Pt): void {
  const style = nodeStyles.value.find((item) => item.id === styleId)
  if (style === undefined) return
  const where = twin2dDropPoint(at, style.size, props.config.canvas, snap.value)
  const added = addNode(props.config, twin2dNodeSeed(style, where))
  if (added.id === null) return
  emit('change', added.config)
  props.selection.select('nodes', added.id)
}

/**
 * 更新标注层输出的对齐参考线。
 * @param lines 对齐参考线列表
 */
function showGuides(lines: readonly Twin2dGuideLine[]): void {
  markGuides.value = lines
}

/** 结束拉线预览并清空起手状态。 */
function endConnect(): void {
  portGrab.value = null
}

/**
 * 记录端口或轮廓拉线起手信息以启动连线预览。
 * @param nodeId 节点 ID
 * @param portId 端口 ID
 * @param event 起手指针事件
 * @param t 轮廓吸附参数位置
 */
function grabPort(
  nodeId: string,
  portId: string,
  event: PointerEvent,
  t?: number,
): void {
  portGrab.value = { nodeId, portId, event, t }
}

/**
 * 批量选中框选命中的同类实体。
 * @param kind 实体类别
 * @param ids 命中的实体 ID 列表
 * @param additive 是否为增量多选
 */
function pickMany(
  kind: Twin2dPickKind,
  ids: readonly string[],
  additive: boolean,
): void {
  props.selection.selectMany(kind, ids, additive)
}
const canvasRef = ref<{ cancelGesture: () => boolean } | null>(null)

/** 取消画布上当前进行中的手势并返回是否取消成功。 */
function cancelGesture(): boolean {
  return canvasRef.value?.cancelGesture() ?? false
}

defineExpose({ cancelGesture })
</script>

<template>
  <EditorCanvas
    ref="canvasRef"
    :canvas="config.canvas"
    :fit-request="fitAt"
    @background-down="marqueeSource = $event"
    @drop-style="dropStyle"
  >
    <template #default="api">
      <CanvasMarkLayer
        :canvas="config.canvas"
        :marks="config.marks"
        layer="below"
        :selected-ids="markIds"
        :snap="snap"
        :scale="api.view.scale"
        :start-gesture="api.startGesture"
        :peers="nodeBoxes"
        :editable="true"
        @pick="pickMark"
        @change="commitMarks"
        @guides="showGuides"
      />
      <CanvasEdgeLayer
        :canvas="config.canvas"
        :edges="shownEdges"
        :edge-styles="edgeStyles"
        :nodes="shownNodes"
        :node-styles="nodeStyles"
        :selected-ids="edgeIds"
        :snap="snap"
        :scale="api.view.scale"
        :to-design="api.toDesign"
        @pick="pickEdge"
        @insert="insertWaypoints"
      />
      <CanvasNodeLayer
        :outline-at="
          (node, style, event) => {
            const at = api.toDesign(event)
            return at === null
              ? null
              : grabOutline(
                  node,
                  style,
                  at,
                  screenToDesignPx(5, api.view.scale),
                )
          }
        "
        :nodes="config.nodes"
        :node-styles="nodeStyles"
        :selected-ids="nodeIds"
        :snap="snap"
        :scale="api.view.scale"
        :start-gesture="api.startGesture"
        :extra-guides="markGuides"
        @pick="pickNode"
        @change="commitNodes"
        @preview="nodeDraft = $event"
        @port-grab="grabPort"
      />
      <CanvasMarkLayer
        :canvas="config.canvas"
        :marks="config.marks"
        layer="above"
        :selected-ids="markIds"
        :snap="snap"
        :scale="api.view.scale"
        :start-gesture="api.startGesture"
        :peers="nodeBoxes"
        :editable="true"
        @pick="pickMark"
        @change="commitMarks"
        @guides="showGuides"
      />
      <CanvasEdgeHandles
        v-if="focusedEdge !== null"
        :canvas="config.canvas"
        :edge="focusedEdge"
        :nodes="shownNodes"
        :node-styles="nodeStyles"
        :edge-styles="edgeStyles"
        :snap="snap"
        :scale="api.view.scale"
        :start-gesture="api.startGesture"
        :cancel-gesture="api.cancelGesture"
        @preview="edgeDraft = $event"
        @change="commitEdge"
      />
      <CanvasConnectPreview
        :canvas="config.canvas"
        :source="portGrab"
        :nodes="config.nodes"
        :node-styles="nodeStyles"
        :scale="api.view.scale"
        :start-gesture="api.startGesture"
        :cancel-gesture="api.cancelGesture"
        @connect="connect"
        @done="endConnect"
      />
      <CanvasMarquee
        :canvas="config.canvas"
        :targets="entityBoxes"
        :source="marqueeSource"
        :start-gesture="api.startGesture"
        @pick="pickMany"
        @clear="selection.clear()"
        @done="marqueeSource = null"
      />
    </template>
  </EditorCanvas>
</template>
