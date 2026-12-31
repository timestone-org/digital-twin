/** @fileoverview 时序槽取数生命周期管理，按计划变化发起批量取数并在切换或卸载时取消在途请求。 */
import type {
  BindingSpec,
  BindingView,
  SeriesOutcome,
  SeriesReader,
} from '@dt/contracts'
import {
  computed,
  onScopeDispose,
  shallowRef,
  watch,
  type ShallowRef,
} from 'vue'

import type { BindingSlot } from './moduleValues'
import {
  openingSlots,
  planSeries,
  readErrorMessage,
  slotsOfFailure,
  slotsOfOutcomes,
  type SeriesPlan,
} from './seriesSlots'

/** 时序槽取数组合式函数输入参数。 */
export interface SeriesSlotsInput {
  /** 返回模块清单声明的绑定槽。 */
  specs: () => readonly BindingSpec[]
  /** 返回该节点的全部绑定。 */
  bindings: () => readonly BindingView[]
  /** 返回批量取数读取器；未提供时不接管时序槽。 */
  read: () => SeriesReader | undefined
  /** 返回刷新节拍序号。 */
  epoch: () => number
  /** 按台账编码返回对应台账变更节拍序号。 */
  datasetEpoch?: (tableCode: string) => number
}

const NO_SLOTS: ReadonlyMap<string, BindingSlot> = new Map() // 空时序槽映射

/** 单格模块时序取数运行状态。 */
interface RunState {
  slots: ShallowRef<ReadonlyMap<string, BindingSlot>>
  /** 当前在途请求取消控制器。 */
  inFlight: AbortController | null
  /** 当前取数轮次序号。 */
  runId: number
  /** 上一轮各请求的取数身份键映射。 */
  carried: ReadonlyMap<string, string>
}

/**
 * 接收指定轮次的批量取数结果并更新对应槽状态。
 * @param state 当前运行状态
 * @param runId 本轮请求序号
 * @param current 本轮取数计划
 * @param pending 取数异步任务
 */
async function settle(
  state: RunState,
  runId: number,
  current: SeriesPlan,
  pending: Promise<ReadonlyMap<string, SeriesOutcome>>,
): Promise<void> {
  try {
    const outcomes = await pending
    if (state.runId !== runId) return
    state.slots.value = slotsOfOutcomes(current, outcomes)
  } catch (error) {
    if (state.runId !== runId) return
    state.slots.value = slotsOfFailure(current, readErrorMessage(error))
  }
}

/**
 * 取消上一轮请求并按新计划启动本轮时序取数。
 * @param state 当前运行状态
 * @param current 本轮取数计划
 * @param read 批量取数读取器
 */
function start(
  state: RunState,
  current: SeriesPlan,
  read: SeriesReader | undefined,
): void {
  const runId = ++state.runId
  state.inFlight?.abort()
  state.inFlight = null
  if (read === undefined) {
    state.slots.value = NO_SLOTS
    state.carried = new Map()
    return
  }
  state.slots.value = openingSlots(current, state.slots.value, state.carried)
  state.carried = current.detailKeys
  if (current.requests.length === 0) return
  const own = new AbortController()
  state.inFlight = own
  void settle(state, runId, current, read(current.requests, own.signal))
}

/**
 * 订阅节点时序绑定槽并维护其响应式取数状态。
 * @param input 时序槽输入参数
 */
export function useSeriesSlots(
  input: SeriesSlotsInput,
): ShallowRef<ReadonlyMap<string, BindingSlot>> {
  const state: RunState = {
    slots: shallowRef<ReadonlyMap<string, BindingSlot>>(NO_SLOTS),
    inFlight: null,
    runId: 0,
    carried: new Map(),
  }
  const plan = computed(() =>
    planSeries({
      specs: input.specs(),
      bindings: input.bindings(),
      epoch: input.epoch(),
      ...(input.datasetEpoch === undefined
        ? {}
        : { datasetEpoch: input.datasetEpoch }),
    }),
  )
  watch(
    () => plan.value.signature,
    () => start(state, plan.value, input.read()),
    { immediate: true },
  )
  onScopeDispose(() => {
    state.runId += 1
    state.inFlight?.abort()
    state.inFlight = null
  })
  return state.slots
}
