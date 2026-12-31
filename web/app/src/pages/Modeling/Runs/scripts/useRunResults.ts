/** @fileoverview 历史训练及各步骤结果的查询与状态管理。 */
import type {
  ModelingNodeRun,
  ModelingNodeRunSummary,
  ModelingOperator,
  ModelingRun,
} from '@dt/contracts'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import {
  getModelingNodeRun,
  getModelingRun,
  listModelingOperators,
} from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

import {
  hasSampleSplit,
  readRunSamples,
  type RunSamples,
} from '../../scripts/runSamples'

/** 创建训练结果查询所需的响应式状态集合。 */
function createState() {
  return {
    run: shallowRef<ModelingRun | null>(null),
    node: shallowRef<ModelingNodeRun | null>(null),
    nodeId: ref(''),
    samples: shallowRef<RunSamples | null>(null),
    sampleError: ref(''),
    sampleRead: useRacedFetch(),
    operators: shallowRef<readonly ModelingOperator[]>([]),
    loading: ref(false),
    error: ref(''),
    nodeLoading: ref(false),
    nodeError: ref(''),
    catalogError: ref(''),
    runRead: useRacedFetch(),
    nodeRead: useRacedFetch(),
    catalogRead: useRacedFetch(),
  }
}
/** 训练结果查询状态集合类型。 */
type State = ReturnType<typeof createState>
/**
 * 按步骤序号升序排列节点摘要列表。
 * @param nodes 待排序的步骤摘要列表
 */
function ordered(
  nodes: readonly ModelingNodeRunSummary[],
): ModelingNodeRunSummary[] {
  return [...nodes].sort((left, right) => left.ordinal - right.ordinal)
}
/**
 * 选择训练结果默认展示的步骤 ID。
 * @param run 训练详情
 * @param preferred 期望优先选中的步骤 ID
 */
function preferredNode(run: ModelingRun, preferred: string): string {
  const nodes = ordered(run.nodes)
  if (nodes.some((node) => node.node_id === preferred)) return preferred
  return (
    nodes.filter((node) => node.has_preview).at(-1)?.node_id ??
    nodes.find((node) => node.status === 'failed')?.node_id ??
    nodes.at(-1)?.node_id ??
    ''
  )
}
/**
 * 清空当前训练及步骤相关的查询状态。
 * @param state 查询状态集合
 */
function clearRun(state: State): void {
  state.runRead.cancel()
  state.sampleRead.cancel()
  state.samples.value = null
  state.sampleError.value = ''
  state.nodeRead.cancel()
  state.run.value = null
  state.node.value = null
  state.nodeId.value = ''
  state.loading.value = false
  state.nodeLoading.value = false
  state.error.value = ''
  state.nodeError.value = ''
}
/**
 * 清空训练结果与算子目录的全部查询状态。
 * @param state 查询状态集合
 */
function clearAll(state: State): void {
  clearRun(state)
  state.catalogRead.cancel()
  state.operators.value = []
  state.catalogError.value = ''
}
/**
 * 加载本次训练的样本数量统计。
 * @param state 查询状态集合
 * @param run 训练详情
 * @param node 当前步骤结果详情
 */
function loadSamples(
  state: State,
  run: ModelingRun,
  node: ModelingNodeRun,
): void {
  if (state.samples.value || !hasSampleSplit(run)) return
  state.sampleError.value = ''
  void state.sampleRead.run((signal) => readRunSamples(run, signal, node), {
    ok: (counts) => {
      state.samples.value = counts
    },
    fail: (cause) => {
      state.sampleError.value = describeError(cause)
    },
    settled: () => {},
  })
}

/**
 * 读取指定步骤的运行结果详情。
 * @param state 查询状态集合
 * @param nodeId 目标步骤 ID
 */
async function loadNode(state: State, nodeId: string): Promise<void> {
  state.nodeRead.cancel()
  state.node.value = null
  state.nodeError.value = ''
  state.nodeLoading.value = false
  const run = state.run.value
  if (!run || !run.nodes.some((node) => node.node_id === nodeId)) return
  state.nodeId.value = nodeId
  state.nodeLoading.value = true
  await state.nodeRead.run(
    (signal) => getModelingNodeRun(run.id, nodeId, signal),
    {
      ok: (result) => {
        state.node.value = result
        loadSamples(state, run, result)
      },
      fail: (caught) => {
        state.nodeError.value = describeError(caught)
      },
      settled: () => {
        state.nodeLoading.value = false
      },
    },
  )
}
/**
 * 读取指定训练的详情并加载默认步骤结果。
 * @param state 查询状态集合
 * @param runId 目标训练 ID
 * @param preferred 期望优先选中的步骤 ID
 */
async function loadRun(
  state: State,
  runId: string,
  preferred = '',
): Promise<void> {
  clearRun(state)
  state.loading.value = true
  await state.runRead.run((signal) => getModelingRun(runId, signal), {
    ok: (result) => {
      state.run.value = result
      const nodeId = preferredNode(result, preferred)
      state.nodeId.value = nodeId
      if (nodeId) void loadNode(state, nodeId)
    },
    fail: (caught) => {
      state.error.value = describeError(caught)
    },
    settled: () => {
      state.loading.value = false
    },
  })
}
/**
 * 加载算子说明目录。
 * @param state 查询状态集合
 */
async function loadOperators(state: State): Promise<void> {
  state.catalogError.value = ''
  await state.catalogRead.run((signal) => listModelingOperators(signal), {
    ok: (result) => {
      state.operators.value = result
    },
    fail: (caught) => {
      state.catalogError.value = describeError(caught)
    },
    settled: () => {},
  })
}
/**
 * 提供历史训练及步骤结果的查询、切换与刷新能力。
 * @param runId 当前目标训练 ID 读取函数
 */
export function useRunResults(runId: () => string | null) {
  const state = createState()
  const nodes = computed(() => ordered(state.run.value?.nodes ?? []))
  const snapshot = computed(() =>
    state.run.value?.graph.nodes.find((node) => node.id === state.nodeId.value),
  )
  const operator = computed(() =>
    state.operators.value.find(
      (item) => item.code === snapshot.value?.operator,
    ),
  )
  watch(
    runId,
    (id) => {
      clearAll(state)
      if (!id) return
      void loadRun(state, id)
      void loadOperators(state)
    },
    { immediate: true },
  )
  onScopeDispose(() => clearAll(state))
  return {
    ...state,
    nodes,
    operator,
    config: computed(() => snapshot.value?.config ?? {}),
    selectNode: (id: string) => loadNode(state, id),
    refreshNode: () => loadNode(state, state.nodeId.value),
    refreshOperators: () => loadOperators(state),
    refresh: () => {
      const id = runId()
      if (id) return loadRun(state, id, state.nodeId.value)
      return Promise.resolve()
    },
  }
}
