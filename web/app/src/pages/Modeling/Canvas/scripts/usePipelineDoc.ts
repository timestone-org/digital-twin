/** @fileoverview 管理单条建模流水线的读取、保存与工作流图静态校验状态。 */
import type {
  ModelingGraph,
  ModelingGraphCheck,
  ModelingGraphIssue,
  ModelingPipeline,
} from '@dt/contracts'
import { useToast } from '@dt/ui'
import type { Ref, ShallowRef } from 'vue'
import { onBeforeUnmount, ref, shallowRef } from 'vue'

import * as modeling from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import type { RacedFetch } from '@/composables/useRacedFetch'
import { useRacedFetch } from '@/composables/useRacedFetch'

import { createPipelineLoader } from './pipelineReads'

/** 单次工作流静态校验的结局分类。 */
export type CheckOutcome = 'valid' | 'invalid' | 'failed' | 'aborted'

/** 执行静态校验所需的流水线与界面状态依赖。 */
interface CheckDeps {
  pipeline: ShallowRef<ModelingPipeline | null>
  issues: Ref<readonly ModelingGraphIssue[]>
  /** 各节点可选的输入列候选映射。 */
  knownColumns: Ref<Readonly<Record<string, string[] | null>>>
  checked: ShallowRef<CheckedGraph | null>
  failedCheckGraph: ShallowRef<ModelingGraph | null>
  toast: ReturnType<typeof useToast>
  raced: RacedFetch
}

/**
 * 校验指定工作流图并更新校验问题与列候选状态。
 * @param deps 校验所需的状态与提示依赖
 * @param graph 待校验的当前工作流图
 * @param isQuiet 为真时校验失败不弹出错误提示
 */
async function runCheck(
  deps: CheckDeps,
  graph: ModelingGraph,
  isQuiet: boolean,
): Promise<CheckOutcome> {
  const current = deps.pipeline.value
  deps.failedCheckGraph.value = null
  if (current === null) return 'failed'
  let outcome: CheckOutcome = 'aborted'
  await deps.raced.run(
    (signal) => modeling.validateModelingGraph(current.id, graph, signal),
    {
      ok: (check: ModelingGraphCheck) => {
        deps.checked.value = { graph, result: check }
        deps.issues.value = check.issues
        deps.knownColumns.value = check.known_columns
        outcome = check.is_valid ? 'valid' : 'invalid'
      },
      fail: (caught) => {
        deps.failedCheckGraph.value = graph
        outcome = 'failed'
        if (!isQuiet) deps.toast.error(describeError(caught))
      },
      settled: () => undefined,
    },
  )
  return outcome
}

/**
 * 保存工作流图并返回更新后的流水线，失败时返回空。
 * @param pipeline 目标流水线记录
 * @param graph 待保存的工作流图
 * @param toast 消息提示实例
 * @param isCurrent 判断当前响应是否仍对应最新会话的函数
 */
async function putGraph(
  pipeline: ModelingPipeline,
  graph: ModelingGraph,
  toast: ReturnType<typeof useToast>,
  isCurrent: () => boolean,
): Promise<ModelingPipeline | null> {
  try {
    const revision =
      graph.format_version === '1.1' || pipeline.graph.format_version === '1.1'
        ? pipeline.graph_revision
        : undefined
    const next = await modeling.updateModelingPipeline(pipeline.id, {
      graph,
      ...(revision === undefined ? {} : { expected_graph_revision: revision }),
    })
    if (isCurrent()) toast.success('已保存')
    return next
  } catch (caught) {
    if (isCurrent()) toast.error(describeError(caught))
    return null
  }
}

/** 创建保存函数所需的流水线状态与代次依赖。 */
interface SaveDeps {
  pipeline: ShallowRef<ModelingPipeline | null>
  isSaving: Ref<boolean>
  toast: ReturnType<typeof useToast>
  generation: () => number
}

/**
 * 创建与当前流水线代次绑定的保存操作。
 * @param deps 保存状态与提示依赖
 */
function createSave(deps: SaveDeps) {
  return async (graph: ModelingGraph) => {
    const current = deps.pipeline.value
    if (current === null || deps.isSaving.value) return false
    const token = deps.generation()
    /** 判断保存请求是否仍属于当前流水线代次。 */
    const isCurrent = () => token === deps.generation()
    deps.isSaving.value = true
    const next = await putGraph(current, graph, deps.toast, isCurrent)
    if (isCurrent()) deps.isSaving.value = false
    if (next === null) return false
    if (isCurrent()) deps.pipeline.value = next
    return true
  }
}

/** 已完成静态校验的工作流图及其结果。 */
interface CheckedGraph {
  graph: ModelingGraph
  result: ModelingGraphCheck
}

/** 初始化流水线文档所需的响应式状态集合。 */
function documentState() {
  return {
    pipeline: shallowRef<ModelingPipeline | null>(null),
    checked: shallowRef<CheckedGraph | null>(null),
    failedCheckGraph: shallowRef<ModelingGraph | null>(null),
    issues: ref<readonly ModelingGraphIssue[]>([]),
    knownColumns: ref<Readonly<Record<string, string[] | null>>>({}),
    isLoading: ref(false),
    isSaving: ref(false),
    error: ref<string | null>(null),
  }
}
/** 管理当前建模流水线的加载、保存、静态校验及卸载清理。 */
export function usePipelineDoc() {
  const state = documentState()
  const { pipeline, isSaving } = state
  const toast = useToast()
  const checking = useRacedFetch()
  const loading = useRacedFetch()
  let generation = 0
  onBeforeUnmount(() => {
    generation += 1
    checking.cancel()
    loading.cancel()
  })

  /** 清空当前图的静态校验记录、问题列表与列候选。 */
  function resetCheck(): void {
    state.checked.value = null
    state.failedCheckGraph.value = null
    state.issues.value = []
    state.knownColumns.value = {}
  }
  return {
    ...state,
    load: createPipelineLoader({
      ...state,
      checking,
      loading,
      advance: () => {
        resetCheck()
        return ++generation
      },
    }),
    save: createSave({
      pipeline,
      isSaving,
      toast,
      generation: () => generation,
    }),
    validate: (graph: ModelingGraph, isQuiet = false) =>
      runCheck({ ...state, toast, raced: checking }, graph, isQuiet),
    clearCheck: () => {
      checking.cancel()
      resetCheck()
    },
    stopChecking: () => checking.cancel(),
  }
}
