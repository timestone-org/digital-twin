/** @fileoverview 管理建模画布编辑期自动校验调度与问题列表视图。 */
import type {
  ModelingGraph,
  ModelingGraphIssue,
  ModelingOperator,
} from '@dt/contracts'
import type { ComputedRef, Ref } from 'vue'
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'

import { issueViewsOf } from './graphIssues'

const DEBOUNCE_MS = 400 // 图变更后的自动校验延迟毫秒数

/** 编辑期图校验调度所需的依赖集合。 */
export interface GraphIssuesDeps {
  graph: Ref<ModelingGraph>
  operators: ComputedRef<ReadonlyMap<string, ModelingOperator>>
  issues: Ref<readonly ModelingGraphIssue[]>
  isReplaying: Ref<boolean>
  check: (graph: ModelingGraph) => Promise<unknown>
  stopChecking: () => void
}

/**
 * 监听图变更并自动调度校验，同时提供可定位的问题视图列表。
 * @param deps 图校验依赖集合
 */
export function useGraphIssues(deps: GraphIssuesDeps) {
  const timer = shallowRef<ReturnType<typeof setTimeout> | null>(null)

  /** 取消尚未触发的延迟校验任务。 */
  function cancel(): void {
    if (timer.value !== null) clearTimeout(timer.value)
    timer.value = null
  }

  /** 在非历史回放状态下重新排期一次延迟校验。 */
  function schedule(): void {
    cancel()
    if (deps.isReplaying.value) return
    timer.value = setTimeout(() => {
      timer.value = null
      void deps.check(deps.graph.value)
    }, DEBOUNCE_MS)
  }

  watch(() => deps.graph.value, schedule)
  onBeforeUnmount(() => {
    cancel()
    deps.stopChecking()
  })

  return {
    views: computed(() =>
      issueViewsOf(deps.issues.value, deps.graph.value, deps.operators.value),
    ),
    cancel,
  }
}
