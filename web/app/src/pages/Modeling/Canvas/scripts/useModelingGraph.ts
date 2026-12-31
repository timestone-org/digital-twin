/** @fileoverview 管理建模画布图状态、增删改操作、脏标记与撤销重做历史。 */
import type {
  ModelingGraph,
  ModelingGraphEdge,
  ModelingGraphNode,
  ModelingObservation,
} from '@dt/contracts'
import { computed, shallowRef } from 'vue'
import { MAX_OBSERVATIONS } from './observerCatalog'
import {
  advance,
  applyAlias,
  applyConfig,
  applyMoves,
  dropEdges,
  dropNodes,
  pasteInto,
  pushHistory,
  pushNode,
  putObservation,
} from './graphOps'
import type { CanvasPoint } from './useCanvasViewport'

// 默认空白建模图初始结构
const EMPTY_GRAPH: ModelingGraph = {
  format_version: '1.0',
  nodes: [],
  edges: [],
}
/** 对建模图草稿执行单步变更的提交函数。 */
type Commit = (change: (draft: ModelingGraph) => void) => void
/** 更新指定节点配置对象的函数。 */
type ConfigSetter = (id: string, config: Record<string, unknown>) => void

/**
 * 构建节点与观测项相关的图变更操作集合。
 * @param commit 单步变更提交函数
 * @param setConfig 节点配置更新函数
 * @param hasRoom 判断观测项容量是否充足的函数
 */
function nodeMutations(
  commit: Commit,
  setConfig: ConfigSetter,
  hasRoom: (count: number) => boolean,
) {
  return {
    addNode: (
      operator: string,
      at: CanvasPoint,
      config: Record<string, unknown> = {},
    ): string => {
      let id = ''
      commit((draft) => {
        id = pushNode(draft, operator, at, config)
      })
      return id
    },
    setObservation: (
      item: Omit<ModelingObservation, 'id'>,
      existingId?: string,
    ): string => {
      if (existingId === undefined && !hasRoom(1)) return ''
      let id = ''
      commit((draft) => {
        id = putObservation(draft, item, existingId)
      })
      return id
    },
    removeNodes: (ids: readonly string[]) =>
      commit((draft) => dropNodes(draft, ids)),
    setConfig,
    setAlias: (id: string, alias: string) =>
      commit((draft) => applyAlias(draft, id, alias)),
    moveNodes: (moves: ReadonlyMap<string, CanvasPoint>) =>
      commit((draft) => applyMoves(draft, moves)),
  }
}

/**
 * 构建连线与批量删除、粘贴相关的图变更操作集合。
 * @param commit 单步变更提交函数
 * @param hasRoom 判断观测项容量是否充足的函数
 */
function edgeMutations(commit: Commit, hasRoom: (count: number) => boolean) {
  return {
    removeEdges: (ids: readonly string[]) =>
      commit((draft) => dropEdges(draft, ids)),
    addEdge: (edge: ModelingGraphEdge) =>
      commit((draft) => {
        draft.edges.push(edge)
      }),
    replaceEdge: (oldEdgeId: string, nextEdge: ModelingGraphEdge) =>
      commit((draft) => {
        dropEdges(draft, [oldEdgeId])
        draft.edges.push(nextEdge)
      }),
    removeSelection: (
      nodeIds: readonly string[],
      edgeIds: readonly string[],
    ) => {
      if (nodeIds.length === 0 && edgeIds.length === 0) return
      commit((draft) => {
        dropNodes(draft, nodeIds)
        dropEdges(draft, edgeIds)
      })
    },
    paste: (
      nodes: readonly ModelingGraphNode[],
      edges: readonly ModelingGraphEdge[],
      offset: CanvasPoint,
      observations?: readonly ModelingObservation[],
    ): string[] => {
      if (!hasRoom(observations?.length ?? 0) || nodes.length === 0) return []
      let pasted: string[] = []
      commit((draft) => {
        pasted = pasteInto(draft, nodes, edges, offset, observations)
      })
      return pasted
    },
  }
}

/**
 * 提取图中所有可被选中的节点与观测项标识。
 * @param graph 当前建模图
 */
function selectableIds(graph: ModelingGraph): string[] {
  return [...graph.nodes, ...(graph.observations ?? [])].map((item) => item.id)
}

/**
 * 创建可合并同一节点连续配置修改的写入器。
 * @param graph 当前建模图状态容器
 * @param commit 单步变更提交函数
 */
function createBatchConfigSetter(
  graph: { value: ModelingGraph },
  commit: Commit,
) {
  let activeNode: string | null = null
  /** 结束当前节点的配置合并批次。 */
  const clear = () => {
    activeNode = null
  }
  /**
   * 更新指定节点配置并按批次记录撤销步骤。
   * @param id 目标节点标识
   * @param config 新的节点配置对象
   */
  const setConfig: ConfigSetter = (id, config) => {
    /**
     * 将目标节点配置写入图草稿。
     * @param draft 待修改的建模图草稿
     */
    const apply = (draft: ModelingGraph) => applyConfig(draft, id, config)
    if (activeNode === id) {
      graph.value = advance(graph.value, apply)
      return
    }
    commit(apply)
    activeNode = id
    queueMicrotask(() => {
      if (activeNode === id) activeNode = null
    })
  }
  return { clear, setConfig }
}

/**
 * 在撤销栈与重做栈之间移动一次图快照。
 * @param from 源历史栈引用
 * @param to 目标历史栈引用
 * @param graph 当前建模图状态容器
 * @param clearBatch 清理配置合并批次的回调
 */
function stepHistory(
  from: { value: ModelingGraph[] },
  to: { value: ModelingGraph[] },
  graph: { value: ModelingGraph },
  clearBatch: () => void,
): void {
  clearBatch()
  const previous = from.value.at(-1)
  if (previous === undefined) return
  from.value = from.value.slice(0, -1)
  to.value = [...to.value, graph.value]
  graph.value = previous
}

/** 提供建模图的响应式状态、编辑操作、脏标记与撤销重做能力。 */
export function useModelingGraph() {
  const graph = shallowRef<ModelingGraph>(structuredClone(EMPTY_GRAPH))
  const history = shallowRef<ModelingGraph[]>([])
  const future = shallowRef<ModelingGraph[]>([])
  const savedGraph = shallowRef(graph.value)
  const isDirty = computed(() => graph.value !== savedGraph.value)
  const nodeIds = computed(() => selectableIds(graph.value))
  const edgeIds = computed(() => graph.value.edges.map((item) => item.id))
  const canUndo = computed(() => history.value.length > 0)
  const canRedo = computed(() => future.value.length > 0)
  /** 清理当前节点配置合并批次的回调。 */
  let clearBatch: () => void = () => undefined
  /**
   * 提交一次图变更并写入撤销历史。
   * @param change 图草稿修改函数
   */
  const commit: Commit = (change) => {
    clearBatch()
    history.value = pushHistory(history.value, graph.value)
    future.value = []
    graph.value = advance(graph.value, change)
  }
  const batched = createBatchConfigSetter(graph, commit)
  clearBatch = batched.clear
  /**
   * 判断新增指定数量的观测项后是否仍在容量上限内。
   * @param count 拟新增的观测项数量
   */
  const hasRoom = (count: number) =>
    (graph.value.observations?.length ?? 0) + count <= MAX_OBSERVATIONS
  return {
    graph,
    nodeIds,
    edgeIds,
    canUndo,
    canRedo,
    isDirty,
    commit,
    ...nodeMutations(commit, batched.setConfig, hasRoom),
    ...edgeMutations(commit, hasRoom),
    reset: (next: ModelingGraph | null) => {
      clearBatch()
      graph.value = structuredClone(next ?? EMPTY_GRAPH)
      history.value = []
      future.value = []
      savedGraph.value = graph.value
    },
    undo: () => stepHistory(history, future, graph, clearBatch),
    redo: () => stepHistory(future, history, graph, clearBatch),
    markSaved: (snapshot = graph.value) => {
      savedGraph.value = snapshot
    },
  }
}
