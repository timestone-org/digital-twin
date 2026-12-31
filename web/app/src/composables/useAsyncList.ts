/** @fileoverview 列表页通用的分页取数状态机，提供加载状态、错误提示与竞态防护。 */

import {
  computed,
  getCurrentScope,
  onScopeDispose,
  ref,
  shallowRef,
  type ComputedRef,
  type Ref,
} from 'vue'
import { ERROR_CODES, type Page } from '@dt/contracts'
import type { DtPaginationState } from '@dt/ui'

import { BizError, TransportError } from '@/api/client'
import { useRacedFetch } from '@/composables/useRacedFetch'

const SHOWN_FIELD_ERRORS = 3 // 校验错误最多展示的字段条数

/**
 * 为参数校验错误拼接逐字段原因摘要。
 * @param caught 业务错误对象
 */
function withFieldErrors(caught: BizError): string {
  const summary = caught.message || '请求失败'
  if (caught.code !== ERROR_CODES.validationFailed) return summary
  const shown = caught.details
    .slice(0, SHOWN_FIELD_ERRORS)
    .map((item) => `${item.field}：${item.message}`)
  if (shown.length === 0) return summary
  const rest = caught.details.length - shown.length
  return `${summary}：${shown.join('；')}${rest > 0 ? `；另有 ${rest} 项` : ''}`
}

/**
 * 将后端业务错误与网络错误转换为面向用户的提示文本。
 * @param caught 捕获的异常对象
 */
export function describeError(caught: unknown): string {
  if (caught instanceof BizError) return withFieldErrors(caught)
  if (caught instanceof TransportError) return caught.message
  return '请求失败，请重试'
}

/** 列表分页查询参数。 */
export interface AsyncListPage {
  page: number
  size: number
}

/** 异步分页列表状态与操作接口。 */
export interface AsyncList<TItem> {
  items: Ref<TItem[]>
  total: Ref<number>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** 分页器绑定状态。 */
  pager: ComputedRef<DtPaginationState>
  reload: () => Promise<void>
  /** 跳转到指定页码并重新拉取数据。 */
  goToPage: (page: number) => Promise<void>
  /** 修改每页条数并回到第一页重新拉取数据。 */
  setSize: (size: number) => Promise<void>
  /** 重置到第一页并重新拉取数据。 */
  reloadFromFirstPage: () => Promise<void>
}

/**
 * 计算当前分页落到空末页时应回退的目标页码，无需回退时返回 null。
 * @param currentPage 当前页码
 * @param itemCount 当前页返回条目数
 * @param total 服务端声明总条数
 * @param pageSize 每页条数
 */
export function resolveFallbackPage(
  currentPage: number,
  itemCount: number,
  total: number,
  pageSize: number,
): number | null {
  if (currentPage <= 1 || itemCount > 0 || total <= 0 || pageSize <= 0) {
    return null
  }
  const lastPage = Math.max(1, Math.ceil(total / pageSize))
  return lastPage < currentPage ? lastPage : null
}

/**
 * 创建并管理异步分页列表状态与请求生命周期。
 * @param fetcher 按当前页码与页大小拉取一页数据
 * @param initialSize 初始每页条数
 */
export function useAsyncList<TItem>(
  fetcher: (query: AsyncListPage, signal: AbortSignal) => Promise<Page<TItem>>,
  initialSize = 20,
): AsyncList<TItem> {
  const items = shallowRef<TItem[]>([])
  const total = ref(0)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const page = ref(1)
  const size = ref(initialSize)
  const raced = useRacedFetch()
  if (getCurrentScope() !== undefined) onScopeDispose(raced.cancel)

  /**
   * 按当前页码与页大小重新拉取列表数据，落到空末页时自动回退末页重拉一次。
   * @param allowFallback 是否允许空末页自动回退
   */
  async function reload(allowFallback = true): Promise<void> {
    loading.value = true
    error.value = null
    let fallbackPage: number | null = null
    /**
     * 执行单次分页拉取任务。
     * @param signal 请求取消信号
     */
    const task = (signal: AbortSignal): Promise<Page<TItem>> =>
      fetcher({ page: page.value, size: size.value }, signal)
    await raced.run(task, {
      ok: ({ items: rows, total: count }) => {
        const nextPage = allowFallback
          ? resolveFallbackPage(page.value, rows.length, count, size.value)
          : null
        if (nextPage !== null) {
          page.value = nextPage
          total.value = count
          fallbackPage = nextPage
          return
        }
        items.value = rows
        total.value = count
      },
      fail: (caught) => {
        error.value = describeError(caught)
        items.value = []
      },
      settled: () => {
        if (fallbackPage === null) loading.value = false
      },
    })
    if (fallbackPage !== null) {
      await reload(false)
    }
  }

  /** 重新拉取当前页列表数据。 */
  const reloadCurrent = (): Promise<void> => reload()

  const pager = computed<DtPaginationState>(() => ({
    page: page.value,
    size: size.value,
    total: total.value,
  }))
  const state = { items, total, loading, error, pager }
  return {
    ...state,
    reload: reloadCurrent,
    ...pageActions({ page, size, reload: reloadCurrent }),
  }
}

/** 分页操作依赖的状态与重载回调。 */
interface PagingRefs {
  page: Ref<number>
  size: Ref<number>
  reload: () => Promise<void>
}

/**
 * 创建翻页、调整页大小与回首页重载操作集合。
 * @param refs 分页状态与重载回调
 */
function pageActions(refs: PagingRefs) {
  return {
    goToPage: async (next: number): Promise<void> => {
      if (next === refs.page.value) return
      refs.page.value = next
      await refs.reload()
    },
    setSize: async (next: number): Promise<void> => {
      if (next === refs.size.value) return
      refs.size.value = next
      refs.page.value = 1
      await refs.reload()
    },
    reloadFromFirstPage: async (): Promise<void> => {
      refs.page.value = 1
      await refs.reload()
    },
  }
}
