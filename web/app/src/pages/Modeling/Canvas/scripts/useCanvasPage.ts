/** @fileoverview 编排建模画布页的文档、工作流图、选中态、校验与运行状态。 */
import type {
  ModelingGraph,
  ModelingNodeRun,
  ModelingNodeRunSummary,
  ModelingOperator,
  ModelingRunSummary,
} from '@dt/contracts'
import { useToast } from '@dt/ui'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'

import { useRacedFetch } from '@/composables/useRacedFetch'

import {
  backToEditing,
  loadCanvasRuns,
  openCanvasPage,
  replayCanvasRun,
} from './canvasPageReads'
import type { PageState } from './canvasPageReads'
import { headlineFromPayload } from './nodeHeadline'
import type { NodeRuntime } from './nodeState'
import { stateOf } from './nodeState'
import { useGraphIssues } from './useGraphIssues'
import { useCanvasSelection } from './useCanvasSelection'
import { useModelingGraph } from './useModelingGraph'
import { usePipelineDoc } from './usePipelineDoc'
import { useRunPolling } from './useRunPolling'

const MAX_PREFETCH = 24 // 单次运行自动预取结果摘要数量上限

/**
 * 将算子目录构建为按代码索引的映射。
 * @param operators 算子定义列表
 */
function operatorsOf(
  operators: readonly ModelingOperator[],
): ReadonlyMap<string, ModelingOperator> {
  return new Map(operators.map((item) => [item.code, item]))
}

/**
 * 将运行节点状态与结果摘要合并为画布运行视图映射。
 * @param nodes 节点运行状态摘要列表
 * @param previews 已加载的节点结果摘要映射
 */
function runtimeOf(
  nodes: readonly ModelingNodeRunSummary[],
  previews: ReadonlyMap<string, ModelingNodeRun>,
): ReadonlyMap<string, NodeRuntime> {
  const table = new Map<string, NodeRuntime>()
  for (const node of nodes) {
    const detail = previews.get(node.node_id)
    table.set(node.node_id, {
      detail,
      state: stateOf(node.status),
      errorText: node.error_text ?? '',
      hasResult: node.has_preview || detail !== undefined,
      /** 返回当前节点摘要对应的卡片标题文本。 */
      get headline() {
        return detail === undefined ? '' : headlineFromPayload(detail.preview)
      },
    })
  }
  return table
}

/**
 * 在预算上限内预取已成功节点的结果摘要。
 * @param state 画布页状态集合
 */
function prefetchPreviews(state: PageState): void {
  const nodes = state.runner.run.value?.nodes ?? []
  let budget = MAX_PREFETCH - state.runner.previews.value.size
  for (const node of nodes) {
    if (budget <= 0) return
    if (node.status !== 'succeeded' || !node.has_preview) continue
    if (state.runner.previews.value.has(node.node_id)) continue
    budget -= 1
    void state.runner.loadPreview(node.node_id, true)
  }
}

/** 创建画布页各子状态与请求生命周期控制器。 */
function createPageState(): PageState {
  return {
    doc: usePipelineDoc(),
    graph: useModelingGraph(),
    selection: useCanvasSelection(),
    runner: useRunPolling(),
    operators: shallowRef<readonly ModelingOperator[]>([]),
    runs: ref<readonly ModelingRunSummary[]>([]),
    isReplaying: ref(false),
    isOpening: ref(false),
    toast: useToast(),
    loading: useRacedFetch(),
    replaying: useRacedFetch(),
    history: useRacedFetch(),
    isDisposed: false,
  }
}

/**
 * 标记画布页已销毁并取消全部在途读取请求。
 * @param state 画布页状态集合
 */
function disposePage(state: PageState): void {
  state.isDisposed = true
  state.loading.cancel()
  state.replaying.cancel()
  state.history.cancel()
}

/**
 * 编排并暴露建模画布页面的状态与加载、回放、校验操作。
 * @param canManage 判断当前用户是否具有编辑权限的函数
 */
export function useCanvasPage(canManage: () => boolean = () => true) {
  const state = createPageState()
  onBeforeUnmount(() => disposePage(state))

  const operatorMap = computed(() => operatorsOf(state.operators.value))
  const runtime = computed(() =>
    runtimeOf(state.runner.run.value?.nodes ?? [], state.runner.previews.value),
  )
  const check = useGraphIssues({
    graph: state.graph.graph,
    operators: operatorMap,
    issues: state.doc.issues,
    isReplaying: computed(() => state.isReplaying.value || !canManage()),
    check: (graph) => state.doc.validate(graph, true),
    stopChecking: state.doc.stopChecking,
  })

  watch([state.graph.nodeIds, state.graph.edgeIds], ([nodes, edges]) =>
    state.selection.prune(nodes, edges),
  )

  watch(
    () => state.runner.run.value?.nodes.map((node) => node.status).join(','),
    () => prefetchPreviews(state),
  )

  return {
    ...state,
    operatorMap,
    runtime,
    loadRuns: (pipelineId: string) => loadCanvasRuns(state, pipelineId),
    open: async (pipelineId: string) => {
      const isLoaded = await openCanvasPage(state, pipelineId, canManage())
      check.cancel()
      return isLoaded
    },
    replay: (runId: string) => replayCanvasRun(state, runId),
    backToEditing: (current: ModelingGraph | null) =>
      backToEditing(state, current),
    issueViews: check.views,
    stopChecking: check.cancel,
  }
}
