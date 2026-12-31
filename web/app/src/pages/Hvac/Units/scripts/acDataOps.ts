/** @fileoverview 「数据与达标」弹窗的数据加载、绑定维护与达标策略保存操作。 */
import type { Ref } from 'vue'
import type {
  AcDataBinding,
  AcDataset,
  AcCompliancePolicy,
} from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import type { RacedFetch } from '@/composables/useRacedFetch'
import { buildLimitRows } from './acLimitForm'
import type { LimitRow } from './acLimitForm'
import type { SourceObjects } from './useSourceObjects'
import {
  emptyWinter,
  seasonalPayload,
  validateSeasonalLimits,
  type WinterDraft,
} from './seasonalLimitForm'

/** 「数据与达标」弹窗的响应式状态集合。 */
export interface ConfigState {
  acUnitId: () => string
  datasets: Ref<AcDataset[]>
  datasetKey: Ref<string>
  bindings: Ref<AcDataBinding[]>
  sourceObject: Ref<string>
  rows: Ref<LimitRow[]>
  winter: Ref<WinterDraft>
  effectiveSeason: Ref<string>
  loadedUnitId: Ref<string>
  loading: Ref<boolean>
  busy: Ref<boolean>
  failure: Ref<string | null>
  snapshot: RacedFetch
  objects: SourceObjects
}

/**
 * 获取当前选中数据集已绑定的外部对象名，未绑定时返回空串。
 * @param state 弹窗状态
 */
export function boundObjectOf(state: ConfigState): string {
  return (
    state.bindings.value.find((item) => item.dataset === state.datasetKey.value)
      ?.source_object ?? ''
  )
}

/**
 * 加载数据集目录、现有绑定及达标策略并初始化表单状态。
 * @param state 弹窗状态
 */
export async function load(state: ConfigState): Promise<void> {
  state.loading.value = true
  state.failure.value = null
  const id = state.acUnitId()
  state.loadedUnitId.value = ''
  state.bindings.value = []
  state.sourceObject.value = ''
  state.rows.value = []
  state.busy.value = false
  state.winter.value = emptyWinter()
  state.effectiveSeason.value = ''
  let loaded = false
  await state.snapshot.run(
    async () =>
      await Promise.all([
        hvac.listAcDatasets(),
        hvac.listAcDataBindings(id),
        hvac.getAcCompliancePolicy(id),
      ]),
    {
      ok: ([catalog, bound, limits]) => {
        state.datasets.value = catalog
        state.bindings.value = bound
        applyPolicy(state, limits)
        state.loadedUnitId.value = id
        state.datasetKey.value = catalog[0]?.key ?? ''
        state.sourceObject.value = boundObjectOf(state)
        loaded = true
      },
      fail: (caught) => (state.failure.value = describeError(caught)),
      settled: () => (state.loading.value = false),
    },
  )
  if (loaded && state.loadedUnitId.value === id) {
    await state.objects.load(state.datasetKey.value)
  }
}

/**
 * 切换当前数据集并刷新对应的可绑定对象列表。
 * @param state 弹窗状态
 * @param key 目标数据集标识
 */
export async function selectDataset(
  state: ConfigState,
  key: string,
): Promise<void> {
  state.datasetKey.value = key
  state.sourceObject.value = boundObjectOf(state)
  await state.objects.load(key)
}

/**
 * 执行异步写操作并统一维护提交态与错误提示。
 * @param state 弹窗状态
 * @param task 待执行的异步写任务
 */
async function write(
  state: ConfigState,
  task: () => Promise<unknown>,
): Promise<boolean> {
  const id = state.acUnitId()
  state.busy.value = true
  state.failure.value = null
  try {
    await task()
    return state.acUnitId() === id
  } catch (caught) {
    if (state.acUnitId() === id) state.failure.value = describeError(caught)
    return false
  } finally {
    if (state.acUnitId() === id) state.busy.value = false
  }
}

/**
 * 保存当前数据集的外部数据源对象绑定。
 * @param state 弹窗状态
 */
export async function saveBinding(state: ConfigState): Promise<boolean> {
  if (state.loadedUnitId.value !== state.acUnitId()) return false
  if (state.sourceObject.value === '') return false
  const id = state.acUnitId()
  return await write(state, async () => {
    const saved = await hvac.putAcDataBinding(
      id,
      state.datasetKey.value,
      state.sourceObject.value,
    )
    if (state.acUnitId() !== id) return
    state.bindings.value = [
      ...state.bindings.value.filter((item) => item.dataset !== saved.dataset),
      saved,
    ]
  })
}

/**
 * 解除当前数据集的外部数据源对象绑定。
 * @param state 弹窗状态
 */
export async function removeBinding(state: ConfigState): Promise<boolean> {
  if (state.loadedUnitId.value !== state.acUnitId()) return false
  const key = state.datasetKey.value
  const id = state.acUnitId()
  return await write(state, async () => {
    await hvac.deleteAcDataBinding(id, key)
    if (state.acUnitId() !== id) return
    state.bindings.value = state.bindings.value.filter(
      (item) => item.dataset !== key,
    )
    state.sourceObject.value = ''
  })
}

/**
 * 校验并保存当前空调全部可配指标的达标策略。
 * @param state 弹窗状态
 */
export async function saveLimits(state: ConfigState): Promise<boolean> {
  if (state.loadedUnitId.value !== state.acUnitId()) return false
  const invalid = validateSeasonalLimits(state.rows.value, state.winter.value)
  if (invalid !== null) {
    state.failure.value = invalid
    return false
  }
  const id = state.acUnitId()
  const payload = seasonalPayload(state.rows.value, state.winter.value)
  return await write(state, async () => {
    const saved = await hvac.putAcCompliancePolicy(id, payload)
    if (state.acUnitId() === id) applyPolicy(state, saved)
  })
}

/**
 * 将服务端返回的达标策略回填到弹窗表单状态。
 * @param state 弹窗状态
 * @param saved 已保存的达标策略
 */
function applyPolicy(state: ConfigState, saved: AcCompliancePolicy): void {
  state.rows.value = buildLimitRows(state.datasets.value, saved.non_winter)
  state.winter.value = {
    isEnabled: saved.winter_period !== null,
    start: saved.winter_period?.start ?? '',
    end: saved.winter_period?.end ?? '',
    rows: buildLimitRows(state.datasets.value, saved.winter),
  }
  state.effectiveSeason.value =
    saved.effective_season === 'winter' ? '冬季' : '非冬季'
}
