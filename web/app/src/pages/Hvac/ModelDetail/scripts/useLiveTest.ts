/** @fileoverview 实时测试弹窗组合式控制器，协调实时工况读取、推荐试算与状态派生。 */

import { computed, onBeforeUnmount, ref } from 'vue'
import type { AcModel } from '@dt/contracts'

import {
  hasAnyReading,
  hasRoomCondition,
  missingSetKeys,
  staleStats,
  toRecommendReadings,
} from '@/features/hvac/liveTest'
import { createLiveActions } from './liveTestActions'
import { createLiveState, type LiveState } from './liveTestState'

const TICK_MS = 30_000 // 参照时刻刷新间隔毫秒数

/**
 * 组合实时测试弹窗的状态、派生视图与操作方法。
 * @param model 当前模型访问器
 */
export function useLiveTest(model: () => AcModel | null) {
  const state = createLiveState()
  const clock = useLiveClock()
  const actions = createLiveActions(model, state)
  onBeforeUnmount(actions.cancel)
  return {
    ...state,
    ...derive(model, state),
    now: clock.now,
    recommend: actions.recommend,
    compare: (units: string[]): Promise<void> => {
      state.comparisonUnits.value = units
      return actions.recommend()
    },
    reload: actions.loadReadings,
    setTuning: actions.setTuning,
    startManual: actions.startManual,
    start: (): void => {
      clock.start()
      actions.start()
    },
    stop: (): void => {
      clock.stop()
      actions.cancel()
    },
  }
}

/** 维护实时测试弹窗的当前参照时刻。 */
function useLiveClock() {
  const now = ref(new Date())
  let timer: ReturnType<typeof setInterval> | null = null

  /** 停止参照时刻更新。 */
  function stop(): void {
    if (timer === null) return
    clearInterval(timer)
    timer = null
  }

  onBeforeUnmount(stop)

  return {
    now,
    start: (): void => {
      stop()
      now.value = new Date()
      timer = setInterval(() => (now.value = new Date()), TICK_MS)
    },
    stop,
  }
}

/**
 * 计算实时测试弹窗的派生展示状态。
 * @param model 当前模型访问器
 * @param state 实时测试弹窗状态
 */
function derive(model: () => AcModel | null, state: LiveState) {
  const units = computed(
    () => state.readings.value?.units ?? state.manualUnits.value,
  )
  const stale = computed(() => staleStats(state.readings.value))
  return {
    units,
    canRecompute: computed(
      () =>
        JSON.stringify(toRecommendReadings(state.draft.value)) !==
          state.appliedReadings.value ||
        state.idleMinutes.value !== state.appliedIdle.value,
    ),
    hasNoUnits: computed(
      () => state.readings.value !== null && units.value.length === 0,
    ),
    onlyExternal: computed(
      () =>
        state.readings.value !== null &&
        units.value.some((unit) => hasAnyReading(unit.readings)) &&
        !units.value.some(hasRoomCondition),
    ),
    allMissing: computed(
      () =>
        state.readings.value !== null &&
        units.value.length > 0 &&
        units.value.every(
          (unit) => unit.sampled_at === null || !hasAnyReading(unit.readings),
        ),
    ),
    missingCount: computed(
      () =>
        (state.readings.value?.units ?? []).filter(
          (unit) => unit.sampled_at === null || !hasAnyReading(unit.readings),
        ).length,
    ),
    staleCount: computed(() => stale.value.count),
    staleMinutes: computed(() => Math.round(stale.value.minutes)),
    missingSets: computed(() => missingSetKeys(model(), state.result.value)),
    isModelRetrained: computed(
      () =>
        state.openedTrainedAt.value !== null &&
        model()?.trained_at !== state.openedTrainedAt.value,
    ),
  }
}
