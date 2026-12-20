/** @fileoverview 点位选择状态管理，整合数据源列表、关键词与语义候选搜索及选中解析。 */
import { computed, ref, type Ref } from 'vue'
import type {
  CollectPoint,
  CollectSource,
  DtSelectOption,
  PointMatchOut,
} from '@dt/contracts'
import { listSources } from '@/api/collect'
import { resolveCollectPoint } from '@/api/collectSearch'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { usePointPickerSearch } from '@/composables/usePointPickerSearch'
import { protocolLabel } from '@/features/collect/protocols'

export { POINT_PICKER_PAGE_SIZE } from '@/composables/usePointPickerSearch'
const SOURCE_PAGE_SIZE = 200 // 数据源列表单页条数
export const ANY_SOURCE = '' // 全部数据源筛选值
/** 点位选择器返回的状态与操作集合类型。 */
export type PointPicker = ReturnType<typeof usePointPicker>

/** 管理数据源选项列表与名称查询。 */
function useSourceList() {
  const sources = ref<readonly CollectSource[]>([])
  const sourceError = ref<string | null>(null)
  /** 加载可选数据源列表。 */
  async function loadSources(): Promise<void> {
    sourceError.value = null
    try {
      sources.value = (await listSources({ size: SOURCE_PAGE_SIZE })).items
    } catch (caught) {
      sources.value = []
      sourceError.value = describeError(caught)
    }
  }
  return {
    sourceError,
    loadSources,
    sourceOptions: computed<DtSelectOption[]>(() => [
      { value: ANY_SOURCE, label: '全部数据源' },
      ...sources.value.map((one) => ({
        value: one.id,
        label: `${one.name} · ${protocolLabel(one.protocol)}`,
      })),
    ]),
    sourceName: (id: string) =>
      sources.value.find((one) => one.id === id)?.name ?? '',
  }
}

/**
 * 管理选中候选点位的配置解析状态。
 * @param error 错误信息状态引用
 */
function usePointSelection(error: Ref<string | null>) {
  const selecting = ref(false)
  const raced = useRacedFetch()
  /**
   * 解析所选候选对应的完整点位配置。
   * @param point 点位或候选匹配项
   */
  async function resolve(
    point: CollectPoint | PointMatchOut,
  ): Promise<CollectPoint | null> {
    if ('address' in point) return point
    selecting.value = true
    error.value = null
    let selected: CollectPoint | null = null
    await raced.run((signal) => resolveCollectPoint(point, signal), {
      ok: (result) => {
        selected = result
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        selecting.value = false
      },
    })
    return selected
  }
  return {
    selecting,
    resolve,
    cancel: () => {
      raced.cancel()
      selecting.value = false
    },
  }
}

/**
 * 创建点位选择器的完整搜索与选择状态。
 * @param initiallyRanked 初始是否启用相关性排序
 */
export function usePointPicker(initiallyRanked = false) {
  const state = usePointPickerSearch(initiallyRanked)
  const selection = usePointSelection(state.error)
  return {
    ...state,
    ...useSourceList(),
    selecting: selection.selecting,
    resolve: selection.resolve,
    search: () => {
      selection.cancel()
      return state.search()
    },
    dispose: () => {
      state.dispose()
      selection.cancel()
    },
  }
}
