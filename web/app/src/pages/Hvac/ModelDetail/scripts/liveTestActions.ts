/** @fileoverview 实时测试弹窗动作集合：获取当前工况、执行推荐试算、切换人工试算与取消在途操作。 */

import type { AcModel } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import {
  draftFromUnits,
  hasRoomCondition,
  isDraftEdited,
  toRecommendReadings,
  withSampleTimes,
} from '@/features/hvac/liveTest'
import { loadManualReadings } from './manualReadings'
import { classifyProblem, type LiveState } from './liveTestState'

/**
 * 创建实时测试弹窗的操作控制器。
 * @param model 获取当前模型的访问器
 * @param state 实时测试弹窗状态
 */
export function createLiveActions(
  model: () => AcModel | null,
  state: LiveState,
) {
  const readingsFetch = useRacedFetch()
  const recommendFetch = useRacedFetch()

  /** 按当前输入条件执行推荐试算。 */
  const recommend = (): Promise<void> =>
    runRecommend(model, state, recommendFetch)
  /** 重置试算草稿并拉取最新房间实时工况。 */
  const loadReadings = (): Promise<void> => {
    recommendFetch.cancel()
    state.recommending.value = false
    state.comparisonUnits.value = []
    state.manualAt.value = null
    state.manualError.value = ''
    state.manualUnits.value = []
    state.appliedReadings.value = '{}'
    state.idleMinutes.value = undefined
    state.appliedIdle.value = undefined
    state.resultEdited.value = false
    return runLoadReadings(model, state, readingsFetch, recommend)
  }

  /**
   * 切换人工微调模式，关闭时还原实时工况读数。
   * @param on 是否开启手动微调
   */
  function setTuning(on: boolean): void {
    state.isTuning.value = on
    if (on) return
    state.draft.value = draftFromUnits(state.readings.value?.units ?? [])
  }

  /** 初始化弹窗状态并加载最新实时工况。 */
  function start(): void {
    state.readings.value = null
    state.readingsProblem.value = null
    state.recommendProblem.value = null
    state.result.value = null
    state.draft.value = {}
    state.idleMinutes.value = undefined
    state.isTuning.value = false
    state.openedTrainedAt.value = model()?.trained_at ?? null
    void loadReadings()
  }

  /** 取消当前进行中的工况读取与推荐请求。 */
  function cancel(): void {
    readingsFetch.cancel()
    recommendFetch.cancel()
    state.loadingReadings.value = false
    state.recommending.value = false
  }

  /** 取消在途操作并切换为人工试算输入模式。 */
  const startManual = (): void => {
    cancel()
    loadManualReadings(model()?.room.id, state, readingsFetch)
  }

  return { loadReadings, recommend, setTuning, startManual, start, cancel }
}

/**
 * 获取房间当前实时工况并在具备有效房间条件时触发推荐。
 * @param model 获取当前模型的访问器
 * @param state 实时测试弹窗状态
 * @param fetcher 异步请求控制器
 * @param recommend 触发推荐试算的回调
 */
async function runLoadReadings(
  model: () => AcModel | null,
  state: LiveState,
  fetcher: RacedFetch,
  recommend: () => Promise<void>,
): Promise<void> {
  const room = model()?.room.id
  if (room === undefined) return
  state.loadingReadings.value = true
  state.readingsProblem.value = null
  state.result.value = null
  state.recommendProblem.value = null
  await fetcher.run(() => hvac.getRoomLiveReadings(room), {
    ok: (got) => {
      state.readings.value = got
      state.draft.value = draftFromUnits(got.units)
      state.idleMinutes.value = got.idle_minutes ?? undefined
      state.isTuning.value = false
      if (got.units.some(hasRoomCondition)) void recommend()
    },
    fail: (caught) => {
      state.readings.value = null
      state.draft.value = {}
      state.readingsProblem.value = classifyProblem(
        caught,
        ERROR_CODES.sourceUnavailable,
        'unavailable',
      )
    },
    settled: () => (state.loadingReadings.value = false),
  })
}

/**
 * 按当前屏幕上的输入条件发起模型推荐试算。
 * @param model 获取当前模型的访问器
 * @param state 实时测试弹窗状态
 * @param fetcher 异步请求控制器
 */
async function runRecommend(
  model: () => AcModel | null,
  state: LiveState,
  fetcher: RacedFetch,
): Promise<void> {
  const found = model()
  if (found === null) return
  const readings = toRecommendReadings(state.draft.value)
  const idle = state.idleMinutes.value
  const units = state.readings.value?.units ?? []
  const edited = isDraftEdited(state.draft.value, units)
  state.recommending.value = true
  state.recommendProblem.value = null
  const live = state.readings.value
  const at = live ? (live.prediction_at ?? live.as_of) : state.manualAt.value
  const body = {
    readings: withSampleTimes(readings, state.draft.value, units, at),
    ...(state.comparisonUnits.value.length
      ? { comparison_units: [...state.comparisonUnits.value] }
      : {}),
    ...(at ? { at } : {}),
    ...(idle === undefined ? {} : { idle_minutes: idle }),
  }
  await fetcher.run(() => hvac.recommendWithAcModel(found.id, body), {
    ok: (got) => {
      state.result.value = got
      state.resultBlind.value = Object.keys(body.readings).length === 0
      state.appliedReadings.value = JSON.stringify(readings)
      state.resultEdited.value =
        edited ||
        state.manualAt.value !== null ||
        idle !== (live?.idle_minutes ?? undefined)
      state.appliedIdle.value = idle
    },
    fail: (caught) => {
      state.result.value = null
      state.recommendProblem.value = classifyProblem(
        caught,
        ERROR_CODES.modelConfigInvalid,
        'unknownUnits',
      )
    },
    settled: () => (state.recommending.value = false),
  })
}
