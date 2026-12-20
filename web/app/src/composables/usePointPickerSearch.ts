/** @fileoverview 点位选择器的关键词列表搜索、语义候选检索与分页扩展状态管理。 */
import { computed, ref, type Ref } from 'vue'
import type { CollectPoint, Page, PointMatchesOut } from '@dt/contracts'
import { AI_ENABLED } from '@/config/app'
import { BizError } from '@/api/client'
import { listPoints } from '@/api/collect'
import { searchCollectPoints } from '@/api/collectSearch'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'

export const POINT_PICKER_PAGE_SIZE = 50 // 列表模式单页条数
const POINT_MATCH_BATCH_SIZE = 20 // 语义候选单批数量
const MAX_POINT_MATCHES = 100 // 语义候选最大加载数量

/** 点位检索查询参数。 */
interface PointQuery {
  q: string | undefined
  sourceId: string | undefined
  ranked: boolean
}

/** 语义候选已加载的结果范围。 */
interface SearchResults {
  limit: Ref<number>
  query: PointQuery | null
}

/**
 * 初始化点位检索状态。
 * @param initiallyRanked 初始是否启用相关性排序
 */
function searchState(initiallyRanked: boolean) {
  const semantic = ref(AI_ENABLED && initiallyRanked)
  return {
    semantic,
    ranked: computed(() => (AI_ENABLED ? semantic.value : initiallyRanked)),
    keyword: ref(''),
    sourceId: ref(''),
    matches: ref<PointMatchesOut | null>(null),
    items: ref<CollectPoint[]>([]),
    total: ref(0),
    loading: ref(false),
    error: ref<string | null>(null),
  }
}
/** 点位检索状态类型。 */
type SearchState = ReturnType<typeof searchState>

/**
 * 从检索状态提取当前有效查询条件。
 * @param state 检索状态
 */
function readQuery(state: SearchState): PointQuery {
  return {
    q: state.keyword.value.trim() || undefined,
    sourceId: state.sourceId.value || undefined,
    ranked: state.ranked.value,
  }
}

/**
 * 按查询条件获取点位列表或相关性候选。
 * @param query 查询条件
 * @param limit 候选数量上限
 * @param signal 请求中止信号
 */
function fetchPoints(
  query: PointQuery,
  limit: number,
  signal: AbortSignal,
): Promise<Page<CollectPoint> | PointMatchesOut> {
  const { q, sourceId, ranked } = query
  if (ranked && q) {
    if (q.length > 300)
      throw new BizError(40001, '点位描述请控制在300字以内', 400, '')
    return searchCollectPoints(q, sourceId, signal, limit)
  }
  return listPoints(
    { q, sourceId, page: 1, size: POINT_PICKER_PAGE_SIZE },
    signal,
  )
}

/**
 * 执行点位检索并更新列表或候选状态。
 * @param state 检索状态
 * @param results 已加载的候选范围
 * @param raced 竞态控制器
 * @param query 查询条件
 * @param limit 候选数量上限
 */
async function search(
  state: SearchState,
  results: SearchResults,
  raced: RacedFetch,
  query: PointQuery,
  limit: number,
): Promise<void> {
  state.loading.value = true
  state.error.value = null
  if (limit === POINT_MATCH_BATCH_SIZE) {
    state.matches.value = null
    state.items.value = []
    state.total.value = 0
    results.limit.value = POINT_MATCH_BATCH_SIZE
    results.query = null
  }
  await raced.run((signal) => fetchPoints(query, limit, signal), {
    ok: (page) => {
      if ('mode' in page) {
        state.matches.value = page
        results.limit.value = limit
        results.query = query
      } else {
        state.items.value = page.items
        state.total.value = page.total
      }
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
 * 创建点位检索与逐批加载状态。
 * @param initiallyRanked 初始是否启用相关性排序
 */
export function usePointPickerSearch(initiallyRanked: boolean) {
  const state = searchState(initiallyRanked)
  const raced = useRacedFetch()
  const results: SearchResults = {
    limit: ref(POINT_MATCH_BATCH_SIZE),
    query: null,
  }
  const isResultFull = computed(
    () => (state.matches.value?.items.length ?? 0) >= results.limit.value,
  )
  const canLoadMore = computed(
    () => isResultFull.value && results.limit.value < MAX_POINT_MATCHES,
  )

  return {
    ...state,
    canLoadMore,
    isSearchLimitReached: computed(
      () => isResultFull.value && results.limit.value === MAX_POINT_MATCHES,
    ),
    hasMore: computed(() => state.total.value > state.items.value.length),
    search: () =>
      search(state, results, raced, readQuery(state), POINT_MATCH_BATCH_SIZE),
    loadMore: () => {
      if (state.loading.value || !canLoadMore.value || results.query === null)
        return Promise.resolve()
      return search(
        state,
        results,
        raced,
        results.query,
        Math.min(
          results.limit.value + POINT_MATCH_BATCH_SIZE,
          MAX_POINT_MATCHES,
        ),
      )
    },
    dispose: () => {
      raced.cancel()
      state.loading.value = false
    },
  }
}
