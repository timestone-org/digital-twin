/** @fileoverview 画布上那张图的唯一真源：增删节点与边、拖动、脏标记、撤销与重做。 */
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

const EMPTY_GRAPH: ModelingGraph = {
  format_version: '1.0',
  nodes: [],
  edges: [],
}
type Commit = (change: (draft: ModelingGraph) => void) => void
type ConfigSetter = (id: string, config: Record<string, unknown>) => void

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

function selectableIds(graph: ModelingGraph): string[] {
  return [...graph.nodes, ...(graph.observations ?? [])].map((item) => item.id)
}

function createBatchConfigSetter(
  graph: { value: ModelingGraph },
  commit: Commit,
) {
  let activeNode: string | null = null
  const clear = () => {
    activeNode = null
  }
  const setConfig: ConfigSetter = (id, config) => {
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

export function useModelingGraph() {
  // ⚠ shallowRef：深响应式 Proxy 会在 structuredClone 时抛 DataCloneError
  const graph = shallowRef<ModelingGraph>(structuredClone(EMPTY_GRAPH))
  const history = shallowRef<ModelingGraph[]>([])
  const future = shallowRef<ModelingGraph[]>([])
  const savedGraph = shallowRef(graph.value)
  const isDirty = computed(() => graph.value !== savedGraph.value)
  const nodeIds = computed(() => selectableIds(graph.value))
  const edgeIds = computed(() => graph.value.edges.map((item) => item.id))
  const canUndo = computed(() => history.value.length > 0)
  const canRedo = computed(() => future.value.length > 0)
  let clearBatch: () => void = () => undefined
  const commit: Commit = (change) => {
    clearBatch()
    history.value = pushHistory(history.value, graph.value)
    future.value = []
    graph.value = advance(graph.value, change)
  }
  const batched = createBatchConfigSetter(graph, commit)
  clearBatch = batched.clear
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
