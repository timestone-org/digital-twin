/** @fileoverview 「数据与达标」弹窗的状态管理组合式函数。 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { AcDataBinding, AcDataset, DtSelectOption } from '@dt/contracts'

import { useRacedFetch } from '@/composables/useRacedFetch'
import * as ops from './acDataOps'
import type { ConfigState } from './acDataOps'
import type { LimitRow } from './acLimitForm'
import { emptyWinter, type WinterDraft } from './seasonalLimitForm'
import { useSourceObjects } from './useSourceObjects'

/** 「数据与达标」弹窗对外暴露的状态与操作接口。 */
export interface AcDataConfig {
  dataset: ComputedRef<AcDataset | undefined>
  datasetKey: Ref<string>
  datasetOptions: ComputedRef<DtSelectOption[]>
  objectOptions: ComputedRef<DtSelectOption[]>
  loadingObjects: Ref<boolean>
  sourceObject: Ref<string>
  boundObject: ComputedRef<string>
  rows: Ref<LimitRow[]>
  winter: Ref<WinterDraft>
  effectiveSeason: Ref<string>
  loading: Ref<boolean>
  busy: Ref<boolean>
  /** 写操作或校验失败的错误提示。 */
  error: Ref<string | null>
  /** 可绑定对象列表加载失败的错误提示。 */
  objectsError: Ref<string | null>
  load: () => Promise<void>
  /** 重取当前数据集的可绑定对象。 */
  reloadObjects: () => Promise<void>
  selectDataset: (key: string) => Promise<void>
  saveBinding: () => Promise<boolean>
  removeBinding: () => Promise<boolean>
  saveLimits: () => Promise<boolean>
}

/**
 * 创建「数据与达标」弹窗的状态与操作集合。
 * @param acUnitId 获取当前空调标识的函数
 */
export function useAcDataConfig(acUnitId: () => string): AcDataConfig {
  const state: ConfigState = {
    acUnitId,
    datasets: ref<AcDataset[]>([]),
    datasetKey: ref(''),
    bindings: ref<AcDataBinding[]>([]),
    sourceObject: ref(''),
    rows: ref<LimitRow[]>([]),
    winter: ref(emptyWinter()),
    effectiveSeason: ref(''),
    loadedUnitId: ref(''),
    loading: ref(false),
    busy: ref(false),
    failure: ref<string | null>(null),
    snapshot: useRacedFetch(),
    objects: useSourceObjects(),
  }
  return {
    datasetKey: state.datasetKey,
    sourceObject: state.sourceObject,
    rows: state.rows,
    winter: state.winter,
    effectiveSeason: state.effectiveSeason,
    loading: state.loading,
    busy: state.busy,
    objectOptions: state.objects.options,
    loadingObjects: state.objects.loading,
    boundObject: computed(() => ops.boundObjectOf(state)),
    error: state.failure,
    objectsError: state.objects.error,
    dataset: computed(() =>
      state.datasets.value.find((item) => item.key === state.datasetKey.value),
    ),
    datasetOptions: computed(() =>
      state.datasets.value.map((item) => ({
        value: item.key,
        label: item.name,
      })),
    ),
    load: () => ops.load(state),
    reloadObjects: () => state.objects.load(state.datasetKey.value),
    selectDataset: (key) => ops.selectDataset(state, key),
    saveBinding: () => ops.saveBinding(state),
    removeBinding: () => ops.removeBinding(state),
    saveLimits: () => ops.saveLimits(state),
  }
}
