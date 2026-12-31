/**
 * @fileoverview 素材列表分页加载逻辑，提供类型目录按需加载与防竞态列表查询。
 */
import type { AssetKind } from '@dt/contracts'
import type { Ref } from 'vue'

import type { Asset, AssetKindSpec } from '@/api/assets'
import { listAssetKinds, listAssets } from '@/api/assets'
import { useRacedFetch } from '@/composables/useRacedFetch'

export const PAGE_SIZE = 50 // 追加加载模式每页条数

export const DEFAULT_PAGED_SIZE = 20 // 分页器模式默认每页条数

/** 列表分页策略。 */
export type PaginationMode = 'append' | 'page'

/** 列表加载操作模式。 */
export type LoadMode = 'reset' | 'append' | 'page'

/** 列表加载失败信息及重试参数。 */
export interface AssetListFailure {
  mode: LoadMode
  message: string
  page?: number | undefined
}

/** 素材库列表与分页共享状态。 */
export interface LibraryState {
  assets: Ref<readonly Asset[]>
  kinds: Ref<readonly AssetKindSpec[]>
  isLoading: Ref<boolean>
  listFailure: Ref<AssetListFailure | null>
  error: Ref<string>
  activeKind: Ref<AssetKind | null>
  /** 名称筛选关键词，空字符串表示不过滤。 */
  keyword: Ref<string>
  hasMore: Ref<boolean>
  /** 已从服务端加载的条数偏移。 */
  loaded: Ref<number>
  /** 当前页码（1 起），仅分页模式生效。 */
  page: Ref<number>
  /** 每页条数，仅分页模式可调整。 */
  size: Ref<number>
  paginationMode: PaginationMode
}

/**
 * 将未知异常转换为可供展示的错误消息。
 * @param error 捕获的异常对象
 * @param fallback 默认兜底消息
 */
export function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== ''
    ? error.message
    : fallback
}

/**
 * 确保素材类型目录已加载。
 * @param state 素材库状态
 * @param signal 取消信号
 */
async function ensureKinds(
  state: LibraryState,
  signal: AbortSignal,
): Promise<void> {
  if (state.kinds.value.length > 0) return
  try {
    const kinds = await listAssetKinds()
    if (!signal.aborted) state.kinds.value = kinds
  } catch (caught) {
    if (!signal.aborted) {
      state.error.value = messageOf(caught, '素材类型加载失败')
    }
  }
}

/**
 * 将新加载的素材行按标识去重并追加到现有列表后。
 * @param current 当前已加载列表
 * @param rows 新加载的一页数据
 */
function appended(
  current: readonly Asset[],
  rows: readonly Asset[],
): readonly Asset[] {
  const seen = new Set(current.map((item) => item.id))
  return [...current, ...rows.filter((item) => !seen.has(item.id))]
}

/**
 * 计算本次列表请求的页码、条数上限与偏移量。
 * @param state 素材库状态
 * @param mode 列表加载模式
 * @param targetPage 分页模式目标页码
 */
function resolveRequestRange(
  state: LibraryState,
  mode: LoadMode,
  targetPage?: number,
): { nextPage: number; limit: number; offset: number } {
  if (state.paginationMode === 'page') {
    const nextPage =
      mode === 'reset'
        ? 1
        : Math.max(1, Math.trunc(targetPage ?? state.page.value))
    const pageSize = state.size.value
    return {
      nextPage,
      limit: pageSize + 1,
      offset: (nextPage - 1) * pageSize,
    }
  }
  return {
    nextPage: 1,
    limit: PAGE_SIZE,
    offset: mode === 'append' ? state.loaded.value : 0,
  }
}

/**
 * 将加载结果写回素材库状态。
 * @param state 素材库状态
 * @param mode 列表加载模式
 * @param range 本次请求对应的页码与偏移量
 * @param rows 服务端返回的素材行
 */
function applyLoadedRows(
  state: LibraryState,
  mode: LoadMode,
  range: { nextPage: number; offset: number },
  rows: readonly Asset[],
): void {
  if (state.paginationMode === 'page') {
    const pageSize = state.size.value
    const hasNext = rows.length > pageSize
    const slice = hasNext ? rows.slice(0, pageSize) : rows
    state.assets.value = slice
    state.page.value = range.nextPage
    state.loaded.value = range.offset + slice.length
    state.hasMore.value = hasNext
    return
  }
  state.assets.value =
    mode === 'append' ? appended(state.assets.value, rows) : rows
  state.loaded.value = range.offset + rows.length
  state.hasMore.value = rows.length === PAGE_SIZE
}

/**
 * 创建具备竞态防护的素材列表加载器。
 * @param state 素材库状态
 */
export function createLoader(
  state: LibraryState,
): (kind: AssetKind, mode: LoadMode, targetPage?: number) => Promise<void> {
  const raced = useRacedFetch()
  return async (kind, mode, targetPage) => {
    state.activeKind.value = kind
    state.isLoading.value = true
    state.listFailure.value = null
    state.error.value = ''
    const range = resolveRequestRange(state, mode, targetPage)
    const q = state.keyword.value
    await raced.run(
      async (signal) => {
        await ensureKinds(state, signal)
        if (signal.aborted) return []
        return listAssets(kind, { limit: range.limit, offset: range.offset, q })
      },
      {
        ok: (rows) => applyLoadedRows(state, mode, range, rows),
        fail: (caught) => {
          state.listFailure.value = {
            mode,
            ...(mode === 'page' ? { page: range.nextPage } : {}),
            message: messageOf(caught, '素材列表加载失败'),
          }
        },
        settled: () => (state.isLoading.value = false),
      },
    )
  }
}
