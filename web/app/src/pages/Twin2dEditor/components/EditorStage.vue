<script setup lang="ts">
/**
 * @fileoverview 编辑画布的装配层：把各层按运行态 `Twin2dStage` 的层序摆进视口壳，
 * 把它们上抛的命中收进选中态，把一手势一次的改动收成整份新配置交给页面落 commit。
 *
 * ⚠ 层序与 `Twin2dStage` 逐层对齐（标注 below → 连线 → 节点 → 标注 above，编辑器
 * 特有的把手 / 预览 / 框选压在最上）：编辑器另排一套的话，配了 `below` 的标注在这里
 * 看着在上面、上了大屏跑到下面，而两边单看都对（§7.10 #74）。
 * ⚠ 底图与图案两层只活在 `Twin2dStage` 里（求值函数没出包），编辑器的底是网格；
 * 在这里另写一份求值就是第二处口径，改一处必漏另一处。
 * ⚠ 视口、手势与两向换算全从插槽里接，本层一份都不存：存一份就是第二份真源，
 * 而两份对不上的表现是「画出来的位置与点得中的位置差一截」。
 * ⚠ 本层一个字都不写文档：改动整份上抛，撤销栈归页面的文档态。
 * ⚠ 手势期间的草稿在这里合成一次（`shownNodes` / `shownEdges`），连线与把手一律读
 * 合成表而不是 `config`：读文档态的那些层在整个拖动过程中按旧位置画，松手才跳一次。
 * 合成只换整份引用（草稿本来就是「只换被拖那几个、其余原样」的一份新表），一次拖动
 * 几百帧，每帧再拷一遍全表就成了拖着卡。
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

/** 从一个端口拉线的那一手；换一个 `event` 对象即起一次新预览。 */
interface PortGrab {
  nodeId: string
  portId: string
  event: PointerEvent
  t?: number | undefined
}

const props = withDefaults(
  defineProps<{
    /** 整份 2D 孪生配置；本层只读，改动一律整份上抛。 */
    config: Twin2dConfig
    /** 画布这一条选中轴；大纲与检查器共用同一份。 */
    selection: Twin2dEditorSelection
    /** 「适应」的信号：每加一次就重新取一次景。 */
    fitRequest?: number
  }>(),
  { fitRequest: 0 },
)

const emit = defineEmits<{
  /** 一手势一次：整份新配置交给页面落一次 commit。 */
  change: [config: Twin2dConfig]
}>()

/**
 * ⚠ 模板里直接读 `fitRequest` 会被 `vue-tsc` 判成可能为 undefined（`withDefaults`
 * 的缺省值在它眼里不作数），所以从这里过一手，不在模板上撒 `?.`（同 `Twin2dStage`）。
 */
const fitAt = computed(() => props.fitRequest)

/** 从端口拉出来的那一手；null = 没在拉线。 */
const portGrab = shallowRef<PortGrab | null>(null)

/** 画布空白上按下的那一下；框选按它起手，null = 没在框。 */
const marqueeSource = shallowRef<PointerEvent | null>(null)

/** 拖把手期间的草稿边；连线层照它画，null = 照文档画。 */
const edgeDraft = shallowRef<Twin2dEdge | null>(null)

/** 拖节点期间那一帧的草稿表（节点层逐帧交上来）；null = 没在拖。 */
const nodeDraft = shallowRef<readonly Twin2dNode[] | null>(null)

/** 标注层这一帧吸出来的参考线；参考线只有节点层一副画法。 */
const markGuides = shallowRef<readonly Twin2dGuideLine[]>([])

// 同 id 以文档里那一份为准，落不到才回预置库（§13.4）；`uniqueBy` 留最先出现的一条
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

/** 吸附按这张图自己的栅格走；开关与阈值暂用缺省。 */
const snap = computed(() => ({
  ...TWIN_2D_DEFAULT_SNAP,
  grid: props.config.canvas.grid,
}))

const nodeIds = computed(() => props.selection.idsOf('nodes'))
const edgeIds = computed(() => props.selection.idsOf('edges'))
const markIds = computed(() => props.selection.idsOf('marks'))

/**
 * 连线看得见的那份节点表：拖节点期间是这一帧的草稿，平时就是文档态。
 * ⚠ 只有画出来的东西读它。框选盒与标注能吸的层外盒仍读文档态：那两件事与拖节点
 * 互斥（一次只跑一个手势），而 `entityBoxes` 每算一遍都要把全图的走线重排一次。
 */
const shownNodes = computed<readonly Twin2dNode[]>(
  () => nodeDraft.value ?? props.config.nodes,
)

/** 拖把手期间连线层照草稿画：不换的话线停在原处，只有把手在动。 */
const shownEdges = computed<readonly Twin2dEdge[]>(() => {
  const draft = edgeDraft.value
  if (draft === null) return props.config.edges
  return props.config.edges.map((edge) => (edge.id === draft.id ? draft : edge))
})

/** 出把手的那一条：只在单选一条连线时出。 */
const focusedEdge = computed<Twin2dEdge | null>(() => {
  const ids = edgeIds.value
  if (ids.length !== 1) return null
  return props.config.edges.find((edge) => edge.id === ids[0]) ?? null
})

/**
 * 一条连线在画布上的完整折线；框选盒按它取外接盒。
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

/**
 * 三类实体在画布上占的盒；框选按它判命中，标注拖动按其中的节点盒吸边线。
 * ⚠ 盒一律走 `entityBoxes`：在这里另算一份的话，转过 90° 的节点框得中的范围与它
 * 画出来的范围对不上，而两处单看都对。
 */
const entityBoxes = computed<readonly Twin2dEntityBox[]>(() => {
  const styles = new Map(nodeStyles.value.map((style) => [style.id, style]))
  const boxes: Twin2dEntityBox[] = []
  for (const node of props.config.nodes) {
    const style = styles.get(node.styleId)
    // 样式悬空的节点画不出来，也就框不中：与节点层「整个不画」同口径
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

/** 标注能吸的层外盒只有节点那些；标注自己那几条由标注层补齐。 */
const nodeBoxes = computed<readonly Twin2dSnapBox[]>(() =>
  entityBoxes.value
    .filter((entry) => entry.kind === 'nodes')
    .map((entry) => entry.box),
)

/**
 * 命中一个实体：加选切换去留，否则整条轴换成这一个。
 * @param kind 这一类
 * @param id 命中的 id
 * @param additive 按住了 Ctrl / ⌘
 */
function pick(kind: Twin2dPickKind, id: string, additive: boolean): void {
  if (additive) props.selection.toggle(kind, id)
  else props.selection.select(kind, id)
}

/**
 * 命中一个节点。
 * @param id 命中的节点
 * @param additive 按住了 Ctrl / ⌘
 */
function pickNode(id: string, additive: boolean): void {
  pick('nodes', id, additive)
}

/**
 * 命中一条标注。
 * @param id 命中的标注
 * @param additive 按住了 Ctrl / ⌘
 */
function pickMark(id: string, additive: boolean): void {
  pick('marks', id, additive)
}

/**
 * 连线上按下：修饰键从事件上读，选中怎么算与另外两类同一条。
 * @param edgeId 这一条
 * @param event 那一下 pointerdown
 */
function pickEdge(edgeId: string, event: PointerEvent): void {
  pick('edges', edgeId, event.ctrlKey || event.metaKey)
}

/**
 * 换一份节点表。
 * @param nodes 整份新节点
 */
function commitNodes(nodes: readonly Twin2dNode[]): void {
  emit('change', { ...props.config, nodes })
}

/**
 * 换一份标注表。
 * @param marks 整份新标注
 */
function commitMarks(marks: readonly Twin2dMark[]): void {
  emit('change', { ...props.config, marks })
}

/**
 * 换一份连线表。
 * @param edges 整份新连线
 */
function commitEdges(edges: readonly Twin2dEdge[]): void {
  emit('change', { ...props.config, edges })
}

/**
 * 换掉整份里的一条连线，其余原样。
 * @param next 改过的那一条
 */
function commitEdge(next: Twin2dEdge): void {
  commitEdges(
    props.config.edges.map((edge) => (edge.id === next.id ? next : edge)),
  )
}

/**
 * 双击线上一点插了一个拐点。
 * @param edgeId 这一条
 * @param waypoints 整份新拐点
 */
function insertWaypoints(
  edgeId: string,
  waypoints: readonly Twin2dWaypoint[],
): void {
  const edge = props.config.edges.find((item) => item.id === edgeId)
  // ⚠ 走不到：id 就是连线层从这份表里拿的；留着只为收住 find 的可空
  if (edge === undefined) return
  commitEdge({ ...edge, waypoints })
}

/**
 * 拉线松手落到一个节点上：造一条新连线接上去，并选中它。
 * ⚠ 走 `addEdge` 而不是就地拼一条：id 口径、缺省值与归一化只有那一支，与「加节点」
 * 走 `addNode` 同一个理由。
 * @param from 起手那一端
 * @param to 落点那一端
 */
function connect(from: Twin2dEndpoint, to: Twin2dEndpoint): void {
  // 预置库恒非空，`??` 那一支走不到；留着只为收住下标可空
  const styleId = edgeStyles.value[0]?.id ?? ''
  const added = addEdge(props.config, { styleId, from, to })
  // ⚠ 走不到：两端都是画布上真实节点，归一化没有丢弃它的理由
  if (added.id === null) return
  emit('change', added.config)
  props.selection.select('edges', added.id)
}

/**
 * 从调色板拖下来一份样式：在落点新建一个节点，并把选中换成它。
 * ⚠ 走 `addNode` 而不是就地拼一个（与「点一下加一个」同一支）：缺省值抄一份出来，
 * 抄的那份一旦与归一化不一致，新节点会在「存一次再读回来」之后悄悄变样。
 * ⚠ 落点先过 `twin2dDropPoint`：不摆正、不吸网格的话，拖出来的节点会偏在光标右下方，
 * 且与键盘挪出来的节点从此对不齐，而图上看着只是「差一点点」。
 * ⚠ 样式落不到就整手作废：摆正那一步要按样式的缺省尺寸算，而拿不到尺寸时落下去的
 * 是一个画不出来的节点。
 * ⚠ 新节点必须接着选中：右栏那时正画着上一个选中的东西，拖完不换的话，用户改的
 * 每一项都落在别的节点上。
 * @param styleId 拖下来的那份样式
 * @param at 松手那一点（设计坐标）
 */
function dropStyle(styleId: string, at: Pt): void {
  const style = nodeStyles.value.find((item) => item.id === styleId)
  if (style === undefined) return
  const where = twin2dDropPoint(at, style.size, props.config.canvas, snap.value)
  const added = addNode(props.config, twin2dNodeSeed(style, where))
  // 归一化没收下这一条时（`addNode` 交回原样的配置）就当没拖过，不塞一格空步进撤销栈
  if (added.id === null) return
  emit('change', added.config)
  props.selection.select('nodes', added.id)
}

/**
 * 标注层这一帧吸出来的参考线。
 * ⚠ 两层共用这一支：各写各的内联处理器，改一处必漏另一处。
 * @param lines 这一帧要画的参考线；手势收场时是空表
 */
function showGuides(lines: readonly Twin2dGuideLine[]): void {
  markGuides.value = lines
}

/** 拉线这一手收场了（连上或丢弃都发）。 */
function endConnect(): void {
  portGrab.value = null
}

/**
 * 从一个端口点起手。
 * @param nodeId 端口所在的节点
 * @param portId 端口
 * @param event 起手的那一下 pointerdown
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
 * 框住了一批同类实体。
 * @param kind 这一批的类别
 * @param ids 命中的 id
 * @param additive 按住了 Ctrl / ⌘
 */
function pickMany(
  kind: Twin2dPickKind,
  ids: readonly string[],
  additive: boolean,
): void {
  props.selection.selectMany(kind, ids, additive)
}
const canvasRef = ref<{ cancelGesture: () => boolean } | null>(null)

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
