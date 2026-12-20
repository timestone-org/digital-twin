/** @fileoverview 管理节点结果弹窗的目标节点、详情数据、参数快照与输出端口标题。 */
import type {
  ModelingGraph,
  ModelingNodeRun,
  ModelingOperator,
} from '@dt/contracts'
import type { ComputedRef, Ref } from 'vue'
import { computed, ref } from 'vue'

/** 结果弹窗所需的图数据、算子定义与节点运行结果依赖。 */
export interface ResultPanelDeps {
  graph: Ref<ModelingGraph>
  operators: ComputedRef<ReadonlyMap<string, ModelingOperator>>
  /** 读取指定节点的运行详情，尚未加载时返回空。 */
  nodeRunOf: (nodeId: string) => ModelingNodeRun | undefined
  /** 读取指定节点详情加载失败的原因，未失败时返回空。 */
  previewErrorOf: (nodeId: string) => string | undefined
  /** 按需加载指定节点的运行详情。 */
  loadPreview: (nodeId: string) => Promise<void>
  /** 获取当前运行对应的工作流图快照，未运行时返回空。 */
  runGraph: () => ModelingGraph | null
}

/**
 * 管理节点结果弹窗的开关状态与当前节点展示信息。
 * @param deps 结果弹窗所需的图、算子与运行数据依赖
 */
export function useResultPanel(deps: ResultPanelDeps) {
  const nodeId = ref<string | null>(null)

  const labels = computed<Record<string, string>>(() => {
    const graph = deps.runGraph() ?? deps.graph.value
    const node = graph.nodes.find((item) => item.id === nodeId.value)
    if (node === undefined) return {}
    const table: Record<string, string> = {}
    for (const port of deps.operators.value.get(node.operator)?.outputs ?? []) {
      table[port.name] = port.label
    }
    return table
  })

  const config = computed<Record<string, unknown>>(() => {
    const found = deps
      .runGraph()
      ?.nodes.find((item) => item.id === nodeId.value)
    return found?.config ?? {}
  })

  return {
    labels,
    config,
    operator: computed(() => {
      const graph = deps.runGraph() ?? deps.graph.value
      const node = graph.nodes.find((item) => item.id === nodeId.value)
      return node ? deps.operators.value.get(node.operator) : undefined
    }),
    nodeId: computed(() => nodeId.value),
    detail: computed(() =>
      nodeId.value === null ? null : (deps.nodeRunOf(nodeId.value) ?? null),
    ),
    error: computed(() =>
      nodeId.value === null ? '' : (deps.previewErrorOf(nodeId.value) ?? ''),
    ),
    open: async (id: string) => {
      nodeId.value = id
      await deps.loadPreview(id)
    },
    close: () => {
      nodeId.value = null
    },
  }
}
