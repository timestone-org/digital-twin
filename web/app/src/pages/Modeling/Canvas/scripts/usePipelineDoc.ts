/**
 * @fileoverview 一条流水线的读、存与静态校验。
 *
 * ⚠ 存图**不带 `Idempotency-Key`**：PATCH 是幂等的，而带上一个新键反而会让
 * 「连点两次保存」被当成两次不同的写（见 `api/modeling.ts`）。
 * ⚠ 校验按的是**画布上当前那张图**，不是库里那份：让用户在保存前就知道图有
 * 没有问题，是这个端点存在的全部理由。
 */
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

/**
 * 一次校验的结局。`failed` 已经弹过错；`aborted` = 被后一次校验顶掉，结论
 * 属于那一次，这一次什么也说明不了。
 */
export type CheckOutcome = 'valid' | 'invalid' | 'failed' | 'aborted'

/** 跑一次校验要碰的那几摊状态。 */
interface CheckDeps {
  pipeline: ShallowRef<ModelingPipeline | null>
  issues: Ref<readonly ModelingGraphIssue[]>
  /** 逐节点的列候选，参数面板的列选择器读它。 */
  knownColumns: Ref<Readonly<Record<string, string[] | null>>>
  checked: ShallowRef<CheckedGraph | null>
  failedCheckGraph: ShallowRef<ModelingGraph | null>
  toast: ReturnType<typeof useToast>
  raced: RacedFetch
}

/**
 * 静态检查画布上这张图，把问题逐条挂到 `issues` 上。
 *
 * ⚠ 校验的是**画布上当前那张图**，不是库里那份：让用户在保存前就知道图有没有
 * 问题，是这个端点存在的全部理由。
 * ⚠ 边改边校验那一路要 `isQuiet`：每改一笔弹一次 toast 的话，掉线时整屏都是
 * 红条；而按「运行」那一路必须出声，否则用户按了没反应。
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

/** 存图。出错时弹一次并给 null。 */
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

interface SaveDeps {
  pipeline: ShallowRef<ModelingPipeline | null>
  isSaving: Ref<boolean>
  toast: ReturnType<typeof useToast>
  generation: () => number
}

/** 迟到回执仍如实返回，只回填当前资源并结束当前保存状态。 */
function createSave(deps: SaveDeps) {
  return async (graph: ModelingGraph) => {
    const current = deps.pipeline.value
    if (current === null || deps.isSaving.value) return false
    const token = deps.generation()
    const isCurrent = () => token === deps.generation()
    deps.isSaving.value = true
    const next = await putGraph(current, graph, deps.toast, isCurrent)
    if (isCurrent()) deps.isSaving.value = false
    if (next === null) return false
    if (isCurrent()) deps.pipeline.value = next
    return true
  }
}

interface CheckedGraph {
  graph: ModelingGraph
  result: ModelingGraphCheck
}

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
export function usePipelineDoc() {
  const state = documentState()
  const { pipeline, isSaving } = state
  const toast = useToast()
  // 边改边校验：慢的那次后返回不许盖掉快的那次，否则问题清单会退回上一版图的
  const checking = useRacedFetch()
  const loading = useRacedFetch()
  let generation = 0
  onBeforeUnmount(() => {
    generation += 1
    checking.cancel()
    loading.cancel()
  })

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
    /** 校验一张图；按「运行」那一路要看结局，边改边校验那一路只要副作用。 */
    validate: (graph: ModelingGraph, isQuiet = false) =>
      runCheck({ ...state, toast, raced: checking }, graph, isQuiet),
    /** 回看历史时清空：问题清单与列候选都是「正在编辑那张图」的。 */
    clearCheck: () => {
      checking.cancel()
      resetCheck()
    },
    /** 离开画布时作废在飞的那一次校验。 */
    stopChecking: () => checking.cancel(),
  }
}
