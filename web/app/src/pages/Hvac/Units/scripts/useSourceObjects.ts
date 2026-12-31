/** @fileoverview 数据集可绑定外部数据源对象的加载与选项转换逻辑。 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { AcSourceObject, DtSelectOption } from '@dt/contracts'

import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'

/** 可绑定数据源对象的状态与加载接口。 */
export interface SourceObjects {
  items: Ref<AcSourceObject[]>
  options: ComputedRef<DtSelectOption[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** 加载指定数据集的可绑定对象列表，空串表示未选择数据集。 */
  load: (dataset: string) => Promise<void>
}

/** 可绑定对象加载的内部状态。 */
interface ObjectsState {
  items: Ref<AcSourceObject[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  raced: RacedFetch
}

/** 创建可绑定数据源对象的状态与加载器。 */
export function useSourceObjects(): SourceObjects {
  const state: ObjectsState = {
    items: ref<AcSourceObject[]>([]),
    loading: ref(false),
    error: ref<string | null>(null),
    raced: useRacedFetch(),
  }
  return {
    items: state.items,
    loading: state.loading,
    error: state.error,
    options: computed(() => toOptions(state.items.value)),
    load: (dataset) => load(state, dataset),
  }
}

/**
 * 将外部数据源对象列表转换为下拉选项。
 * @param items 外部数据源对象列表
 */
function toOptions(items: readonly AcSourceObject[]): DtSelectOption[] {
  return items.map((item) => ({
    value: item.name,
    label:
      item.caption === null ? item.name : `${item.name}（${item.caption}）`,
  }))
}

/**
 * 加载指定数据集的可绑定外部数据源对象列表。
 * @param state 对象加载状态
 * @param dataset 数据集标识
 */
async function load(state: ObjectsState, dataset: string): Promise<void> {
  if (dataset === '') {
    state.items.value = []
    return
  }
  state.loading.value = true
  state.error.value = null
  await state.raced.run(() => hvac.listAcSourceObjects(dataset), {
    ok: (found) => (state.items.value = found),
    fail: (caught) => {
      state.items.value = []
      state.error.value = describeError(caught)
    },
    settled: () => (state.loading.value = false),
  })
}
