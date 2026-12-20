/** @fileoverview 管理能管目录与系统筛选项的分页查询及状态。 */
import type { ModelingBdmCatalog, ModelingBdmSystems } from '@dt/contracts'
import type { Ref } from 'vue'
import { computed, onScopeDispose, ref, watch } from 'vue'

import { listModelingBdmCatalog, listModelingBdmSystems } from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

/** 能管目录类别。 */
type Kind = ModelingBdmCatalog['kind']

/** 目录查询面板的响应式状态集合。 */
interface CatalogState {
  page: Ref<number>
  name: Ref<string>
  searchBy: Ref<string>
  system: Ref<string>
  appliedName: Ref<string>
  appliedSearchBy: Ref<string>
  appliedSystem: Ref<string>
  result: Ref<ModelingBdmCatalog | null>
  isLoading: Ref<boolean>
  error: Ref<string>
}

/**
 * 监听目录类别与页码变化并触发条件重置或重新查询。
 * @param kind 获取目录类别的函数
 * @param state 目录查询状态
 * @param load 执行分页读取的函数
 */
function watchCatalogPages(
  kind: () => Kind,
  state: CatalogState,
  load: () => Promise<void>,
): void {
  watch(
    [kind, state.page],
    ([nextKind], [previousKind]) => {
      if (nextKind !== previousKind) {
        state.name.value = ''
        state.searchBy.value = 'name'
        state.system.value = ''
        state.appliedName.value = ''
        state.appliedSearchBy.value = 'name'
        state.appliedSystem.value = ''
        if (state.page.value !== 1) {
          state.page.value = 1
          return
        }
      }
      void load()
    },
    { immediate: true },
  )
}

/**
 * 按当前筛选条件加载单页能管目录数据。
 * @param kind 目录类别
 * @param state 目录查询状态
 * @param raced 可取消的请求控制器
 */
async function loadCatalog(
  kind: Kind,
  state: CatalogState,
  raced: ReturnType<typeof useRacedFetch>,
): Promise<void> {
  state.isLoading.value = true
  state.error.value = ''
  state.result.value = null
  await raced.run(
    (signal) =>
      listModelingBdmCatalog(
        {
          kind,
          page: state.page.value,
          ...searchFilter(kind, state),
          system: state.appliedSystem.value,
        },
        signal,
      ),
    {
      ok: (value) => {
        state.result.value = value
      },
      fail: (caught) => {
        state.error.value = describeError(caught)
      },
      settled: () => {
        state.isLoading.value = false
      },
    },
  )
}

/**
 * 根据目录类别与检索模式构造查询参数。
 * @param kind 目录类别
 * @param state 目录查询状态
 */
function searchFilter(kind: Kind, state: CatalogState) {
  const value = state.appliedName.value
  if (kind === 'point' && state.appliedSearchBy.value === 'code')
    return { code: value }
  if (kind === 'point' && state.appliedSearchBy.value === 'keyword')
    return { keyword: value }
  return { name: value }
}

/**
 * 管理测点目录的系统筛选项加载状态。
 * @param kind 获取目录类别的函数
 */
function usePointSystems(kind: () => Kind) {
  const result = ref<ModelingBdmSystems | null>(null)
  const error = ref('')
  const isLoading = ref(false)
  const raced = useRacedFetch()
  /** 加载可选系统列表。 */
  async function load(): Promise<void> {
    raced.cancel()
    result.value = null
    error.value = ''
    isLoading.value = kind() === 'point'
    if (!isLoading.value) return
    await raced.run(listModelingBdmSystems, {
      ok: (value) => {
        result.value = value
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        isLoading.value = false
      },
    })
  }
  watch(kind, () => void load(), { immediate: true })
  onScopeDispose(() => raced.cancel())
  return { result, error, isLoading, load }
}

/**
 * 提供能管目录的分页筛选、系统选项与加载状态。
 * @param kind 获取目录类别的函数
 */
export function useBdmCatalog(kind: () => Kind) {
  const state: CatalogState = {
    page: ref(1),
    name: ref(''),
    searchBy: ref('name'),
    system: ref(''),
    appliedName: ref(''),
    appliedSearchBy: ref('name'),
    appliedSystem: ref(''),
    result: ref<ModelingBdmCatalog | null>(null),
    isLoading: ref(false),
    error: ref(''),
  }
  const raced = useRacedFetch()
  const systems = usePointSystems(kind)
  /** 按当前类别与筛选条件重新加载目录。 */
  const load = () => loadCatalog(kind(), state, raced)
  watchCatalogPages(kind, state, load)
  onScopeDispose(() => raced.cancel())
  /** 应用当前输入的筛选条件并回到第一页查询。 */
  function search(): void {
    state.appliedName.value = state.name.value.trim()
    state.appliedSearchBy.value = state.searchBy.value
    state.appliedSystem.value = state.system.value.trim()
    if (state.page.value === 1) void load()
    else state.page.value = 1
  }
  return {
    ...state,
    load,
    search,
    refresh: load,
    loadSystems: systems.load,
    systemsError: systems.error,
    systemsLoading: systems.isLoading,
    systemCapability: computed(
      () => systems.result.value?.system_filter_available ?? null,
    ),
    systemOptions: computed(() => [
      { value: '', label: '全部系统' },
      ...(systems.result.value?.items ?? []).map((value) => ({
        value,
        label: value,
      })),
    ]),
    items: computed(() => state.result.value?.items ?? []),
    total: computed(() => state.result.value?.total ?? 0),
    hasResult: computed(() => state.result.value !== null),
  }
}
