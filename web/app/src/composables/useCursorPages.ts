/** @fileoverview 游标分页状态：按页替换当前数据并支持前进、后退、跳转与刷新。 */
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  ref,
  shallowRef,
  type ComputedRef,
  type Ref,
} from 'vue'
import type { CursorPage } from '@dt/contracts'

import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'

/** 单页替换式游标分页的状态与操作契约。 */
export interface CursorPages<TItem, TProblem> {
  items: Ref<TItem[]>
  loading: Ref<boolean>
  /** 包含后台刷新在内的取数状态。 */
  isFetching: Ref<boolean>
  hasNext: Ref<boolean>
  /** 是否存在上一页。 */
  hasPrev: ComputedRef<boolean>
  /** 从 1 开始的当前页序。 */
  pageNumber: ComputedRef<number>
  problem: Ref<TProblem | null>
  /** 回到第一页并重置分页路径。 */
  reload: () => Promise<void>
  /** 重取当前页；支持后台刷新模式。 */
  refresh: (options?: { background?: boolean }) => Promise<void>
  cancel: () => void
  next: () => Promise<void>
  prev: () => Promise<void>
  goToPage: (page: number) => Promise<void>
}

/** 已访问各页的入口游标序列，首项为 null。 */
type Trail = readonly (string | null)[]

/** 游标分页内部运行态。 */
interface PagesState<TItem, TProblem> {
  fetcher: (
    after: string | null,
    signal: AbortSignal,
  ) => Promise<CursorPage<TItem>>
  describe: (caught: unknown) => TProblem
  items: Ref<TItem[]>
  loading: Ref<boolean>
  isFetching: Ref<boolean>
  hasNext: Ref<boolean>
  trail: Ref<Trail>
  cursor: Ref<string | null>
  problem: Ref<TProblem | null>
  raced: RacedFetch
}

/**
 * 创建单页替换式游标分页状态。
 * @param fetcher 按游标与中止信号获取一页数据，传入 null 表示第一页
 * @param describe 将异常转换为调用方展示的错误对象
 */
export function useCursorPages<TItem, TProblem>(
  fetcher: (
    after: string | null,
    signal: AbortSignal,
  ) => Promise<CursorPage<TItem>>,
  describe: (caught: unknown) => TProblem,
): CursorPages<TItem, TProblem> {
  const state: PagesState<TItem, TProblem> = {
    fetcher,
    describe,
    items: shallowRef<TItem[]>([]),
    loading: ref(false),
    isFetching: ref(false),
    hasNext: ref(false),
    trail: ref<Trail>([null]),
    cursor: ref<string | null>(null),
    problem: ref<TProblem | null>(null) as Ref<TProblem | null>,
    raced: useRacedFetch(),
  }
  /** 取消在途请求并复位加载态。 */
  const cancel = (): void => {
    state.raced.cancel()
    state.loading.value = false
    state.isFetching.value = false
  }
  if (getCurrentScope() !== undefined) onScopeDispose(cancel)
  return {
    items: state.items,
    loading: state.loading,
    isFetching: state.isFetching,
    hasNext: state.hasNext,
    hasPrev: computed(() => state.trail.value.length > 1),
    pageNumber: computed(() => state.trail.value.length),
    problem: state.problem,
    reload: () => go(state, [null]),
    refresh: (options) => go(state, state.trail.value, options?.background),
    cancel,
    next: () => next(state),
    prev: () => goToPage(state, state.trail.value.length - 1),
    goToPage: (page) => goToPage(state, page),
  }
}

/**
 * 应用成功返回的分页数据并更新游标路径。
 * @param state 分页内部状态
 * @param page 当前返回的游标页
 * @param trail 目标页对应的入口游标路径
 */
function accept<TItem, TProblem>(
  state: PagesState<TItem, TProblem>,
  page: CursorPage<TItem>,
  trail: Trail,
): void {
  state.items.value = page.items
  state.cursor.value = page.next
  state.hasNext.value = page.has_more
  state.problem.value = null
  state.trail.value = trail
}

/**
 * 记录分页请求失败状态；非后台刷新时清空当前页并同步路径。
 * @param state 分页内部状态
 * @param caught 捕获的异常
 * @param trail 目标页对应的入口游标路径
 * @param isBackground 是否为后台刷新
 */
function fail<TItem, TProblem>(
  state: PagesState<TItem, TProblem>,
  caught: unknown,
  trail: Trail,
  isBackground: boolean,
): void {
  state.problem.value = state.describe(caught)
  if (isBackground) return
  state.items.value = []
  state.hasNext.value = false
  state.cursor.value = null
  state.trail.value = trail
}

/**
 * 加载目标游标路径末端对应的数据页。
 * @param state 分页内部状态
 * @param trail 目标页对应的入口游标路径
 * @param isBackground 是否为后台刷新
 */
async function go<TItem, TProblem>(
  state: PagesState<TItem, TProblem>,
  trail: Trail,
  isBackground = false,
): Promise<void> {
  state.loading.value = !isBackground
  state.isFetching.value = true
  const after = trail[trail.length - 1] ?? null
  await state.raced.run((signal) => state.fetcher(after, signal), {
    ok: (page) => accept(state, page, trail),
    fail: (caught) => fail(state, caught, trail, isBackground),
    settled: () => {
      state.loading.value = false
      state.isFetching.value = false
    },
  })
}

/**
 * 翻到下一页；无下一页或正在加载时跳过。
 * @param state 分页内部状态
 */
async function next<TItem, TProblem>(
  state: PagesState<TItem, TProblem>,
): Promise<void> {
  const after = state.cursor.value
  if (after === null || state.loading.value) return
  await go(state, [...state.trail.value, after])
}

/**
 * 跳转到已访问页或紧邻的下一页。
 * @param state 分页内部状态
 * @param page 目标页码（从 1 开始）
 */
async function goToPage<TItem, TProblem>(
  state: PagesState<TItem, TProblem>,
  page: number,
): Promise<void> {
  const trail = state.trail.value
  if (state.loading.value || !Number.isInteger(page) || page < 1) return
  if (page === trail.length + 1) return next(state)
  if (page < trail.length) await go(state, trail.slice(0, page))
}
