/** @fileoverview 游标列表状态：首屏加载替换结果，加载更多按游标追加结果。 */
import { getCurrentScope, onScopeDispose, ref, shallowRef, type Ref } from 'vue'
import type { CursorPage } from '@dt/contracts'

import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'

/** 游标追加式列表的状态与操作契约。 */
export interface CursorList<TItem, TProblem> {
  items: Ref<TItem[]>
  /** 首屏取数中标志。 */
  loading: Ref<boolean>
  loadingMore: Ref<boolean>
  hasMore: Ref<boolean>
  problem: Ref<TProblem | null>
  reload: () => Promise<void>
  loadMore: () => Promise<void>
}

/** 游标列表内部运行态。 */
interface ListState<TItem, TProblem> {
  fetcher: (after: string | null) => Promise<CursorPage<TItem>>
  describe: (caught: unknown) => TProblem
  items: Ref<TItem[]>
  loading: Ref<boolean>
  loadingMore: Ref<boolean>
  hasMore: Ref<boolean>
  cursor: Ref<string | null>
  problem: Ref<TProblem | null>
  raced: RacedFetch
}

/**
 * 创建支持首屏刷新与游标追加的列表状态。
 * @param fetcher 按游标取一页数据，传入 null 表示第一页
 * @param describe 将异常转换为调用方展示的错误对象
 */
export function useCursorList<TItem, TProblem>(
  fetcher: (after: string | null) => Promise<CursorPage<TItem>>,
  describe: (caught: unknown) => TProblem,
): CursorList<TItem, TProblem> {
  const state: ListState<TItem, TProblem> = {
    fetcher,
    describe,
    items: shallowRef<TItem[]>([]),
    loading: ref(false),
    loadingMore: ref(false),
    hasMore: ref(false),
    cursor: ref<string | null>(null),
    problem: ref<TProblem | null>(null) as Ref<TProblem | null>,
    raced: useRacedFetch(),
  }
  if (getCurrentScope() !== undefined)
    onScopeDispose(() => state.raced.cancel())
  return {
    items: state.items,
    loading: state.loading,
    loadingMore: state.loadingMore,
    hasMore: state.hasMore,
    problem: state.problem,
    reload: () => reload(state),
    loadMore: () => loadMore(state),
  }
}

/**
 * 写入成功返回的分页结果。
 * @param state 列表内部状态
 * @param page 当前返回的游标页
 * @param append 是否追加到现有列表末尾
 */
function accept<TItem, TProblem>(
  state: ListState<TItem, TProblem>,
  page: CursorPage<TItem>,
  append: boolean,
): void {
  state.items.value = append
    ? [...state.items.value, ...page.items]
    : page.items
  state.cursor.value = page.next
  state.hasMore.value = page.has_more
  state.problem.value = null
}

/**
 * 处理首屏加载失败并清空列表与游标状态。
 * @param state 列表内部状态
 * @param caught 捕获的异常
 */
function fail<TItem, TProblem>(
  state: ListState<TItem, TProblem>,
  caught: unknown,
): void {
  state.problem.value = state.describe(caught)
  state.items.value = []
  state.hasMore.value = false
  state.cursor.value = null
}

/**
 * 处理追加加载失败并保留已加载数据与游标。
 * @param state 列表内部状态
 * @param caught 捕获的异常
 */
function failAppend<TItem, TProblem>(
  state: ListState<TItem, TProblem>,
  caught: unknown,
): void {
  state.problem.value = state.describe(caught)
}

/**
 * 重新加载第一页数据。
 * @param state 列表内部状态
 */
async function reload<TItem, TProblem>(
  state: ListState<TItem, TProblem>,
): Promise<void> {
  state.loading.value = true
  await state.raced.run(() => state.fetcher(null), {
    ok: (page) => accept(state, page, false),
    fail: (caught) => fail(state, caught),
    settled: () => {
      state.loading.value = false
      state.loadingMore.value = false
    },
  })
}

/**
 * 按当前游标加载下一页；无更多数据或请求进行中时跳过。
 * @param state 列表内部状态
 */
async function loadMore<TItem, TProblem>(
  state: ListState<TItem, TProblem>,
): Promise<void> {
  const after = state.cursor.value
  if (after === null || state.loading.value || state.loadingMore.value) return
  state.loadingMore.value = true
  await state.raced.run(() => state.fetcher(after), {
    ok: (page) => accept(state, page, true),
    fail: (caught) => failAppend(state, caught),
    settled: () => (state.loadingMore.value = false),
  })
}
