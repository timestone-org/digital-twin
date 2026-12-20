/**
 * @fileoverview 素材库组合式状态管理，整合分页查询、上传队列与素材变更操作。
 */
import type { AssetKind } from '@dt/contracts'
import { computed, onUnmounted, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'

import type { Asset, AssetKindSpec } from '@/api/assets'
import {
  DEFAULT_PAGED_SIZE,
  PAGE_SIZE,
  createLoader,
  type AssetListFailure,
  type LibraryState,
  type LoadMode,
  type PaginationMode,
} from './assetLoading'
import { createUploads } from './assetUploads'
import type { UploadJob } from './assetUploads'
import { createWrites } from './assetWrites'

/** 列表加载函数签名。 */
type Load = (
  kind: AssetKind,
  mode: LoadMode,
  targetPage?: number,
) => Promise<void>

/** 素材库初始化选项。 */
export interface AssetLibraryOptions {
  insertUploadedRows?: boolean | undefined
  paginationMode?: PaginationMode | undefined
  pageSize?: number | undefined
}

/** 素材库对外状态与操作接口。 */
export interface AssetLibrary {
  assets: Ref<readonly Asset[]>
  kinds: Ref<readonly AssetKindSpec[]>
  /** 当前素材类型的元数据，未加载时为空。 */
  spec: ComputedRef<AssetKindSpec | null>
  isLoading: Ref<boolean>
  listFailure: Ref<AssetListFailure | null>
  isUploading: ComputedRef<boolean>
  /** 当前上传队列记录。 */
  uploads: Ref<readonly UploadJob[]>
  finishedUploads: ComputedRef<number>
  error: Ref<string>
  /** 当前名称筛选关键词。 */
  keyword: Ref<string>
  /** 是否存在下一页数据。 */
  hasMore: Ref<boolean>
  /** 当前页码（1 起）。 */
  page: Ref<number>
  /** 每页条数。 */
  size: Ref<number>
  reload: (
    kind: AssetKind,
    keyword?: string,
    pageSize?: number,
  ) => Promise<void>
  /** 按上次失败条件重试列表加载。 */
  retry: () => Promise<void>
  /** 更新关键词并从第一页重新加载。 */
  search: (keyword: string) => Promise<void>
  /** 继续加载下一页数据。 */
  loadMore: () => Promise<void>
  /** 跳转至指定页码（分页模式）。 */
  goToPage: (page: number) => Promise<void>
  /** 更新每页条数并重置到第一页（分页模式）。 */
  setSize: (size: number) => Promise<void>
  upload: (kind: AssetKind, files: readonly File[]) => Promise<Asset[]>
  cancelUploads: () => void
  clearFinishedUploads: () => void
  /** 修改素材名称并返回是否成功。 */
  rename: (assetId: string, name: string) => Promise<boolean>
  /** 触发素材重新压缩并返回更新后的素材。 */
  recompress: (assetId: string) => Promise<Asset | null>
  remove: (assetId: string) => Promise<void>
  /** 中止在途上传并清空队列。 */
  abort: () => void
}

/**
 * 创建初始素材库状态对象。
 * @param options 素材库初始化选项
 */
function emptyState(options: AssetLibraryOptions): LibraryState {
  const paginationMode = options.paginationMode ?? 'append'
  const defaultSize = paginationMode === 'page' ? DEFAULT_PAGED_SIZE : PAGE_SIZE
  return {
    assets: ref<readonly Asset[]>([]),
    kinds: ref<readonly AssetKindSpec[]>([]),
    isLoading: ref(false),
    listFailure: ref<AssetListFailure | null>(null),
    error: ref(''),
    activeKind: ref<AssetKind | null>(null),
    keyword: ref(''),
    hasMore: ref(false),
    loaded: ref(0),
    page: ref(1),
    size: ref(options.pageSize ?? defaultSize),
    paginationMode,
  }
}

/**
 * 创建列表查询与翻页操作集合。
 * @param state 素材库状态
 * @param load 列表加载函数
 */
function createReads(
  state: LibraryState,
  load: Load,
): Pick<
  AssetLibrary,
  'retry' | 'search' | 'loadMore' | 'goToPage' | 'setSize'
> {
  return {
    retry: async () => {
      const kind = state.activeKind.value
      const failure = state.listFailure.value
      if (kind === null || failure === null || state.isLoading.value) return
      await load(kind, failure.mode, failure.page)
    },
    search: async (keyword) => {
      const kind = state.activeKind.value
      state.keyword.value = keyword.trim()
      if (kind !== null) await load(kind, 'reset')
    },
    loadMore: async () => {
      const kind = state.activeKind.value
      if (kind === null || !state.hasMore.value || state.isLoading.value) return
      await load(kind, 'append')
    },
    goToPage: async (nextPage) => {
      const kind = state.activeKind.value
      if (kind === null || state.isLoading.value) return
      const clamped = Math.max(1, Math.trunc(nextPage))
      if (clamped === state.page.value && state.listFailure.value === null)
        return
      await load(kind, 'page', clamped)
    },
    setSize: async (nextSize) => {
      if (nextSize <= 0 || nextSize === state.size.value) return
      state.size.value = nextSize
      state.page.value = 1
      const kind = state.activeKind.value
      if (kind !== null) await load(kind, 'reset')
    },
  }
}

/**
 * 分页模式下删除素材后同步当前页或回退上一页。
 * @param state 素材库状态
 * @param load 列表加载函数
 * @param hadMore 删除前是否存在下一页
 */
async function syncPageAfterRemove(
  state: LibraryState,
  load: Load,
  hadMore: boolean,
): Promise<void> {
  const kind = state.activeKind.value
  if (state.paginationMode !== 'page' || kind === null) return
  if (state.assets.value.length === 0 && state.page.value > 1) {
    await load(kind, 'page', state.page.value - 1)
    return
  }
  if (hadMore) await load(kind, 'page', state.page.value)
}

/**
 * 初始化素材库状态并绑定卸载清理。
 * @param options 素材库初始化选项
 */
export function useAssetLibrary(
  options: AssetLibraryOptions = {},
): AssetLibrary {
  const state = emptyState(options)
  const uploads = createUploads()
  const load = createLoader(state)
  const writes = createWrites(state, uploads)

  onUnmounted(uploads.abort)

  /**
   * 删除素材并在分页模式下同步页码内容。
   * @param assetId 目标素材标识
   */
  async function remove(assetId: string): Promise<void> {
    const hadMore = state.hasMore.value
    await writes.remove(assetId)
    if (state.error.value === '') {
      await syncPageAfterRemove(state, load, hadMore)
    }
  }

  return {
    assets: state.assets,
    kinds: state.kinds,
    spec: computed(
      () =>
        state.kinds.value.find(
          (item) => item.kind === state.activeKind.value,
        ) ?? null,
    ),
    isLoading: state.isLoading,
    listFailure: state.listFailure,
    isUploading: uploads.isBusy,
    uploads: uploads.jobs,
    finishedUploads: uploads.finishedCount,
    error: state.error,
    keyword: state.keyword,
    hasMore: state.hasMore,
    page: state.page,
    size: state.size,
    reload: (kind, keyword = state.keyword.value, pageSize) => {
      state.keyword.value = keyword.trim()
      if (
        state.paginationMode === 'page' &&
        pageSize !== undefined &&
        pageSize > 0
      ) {
        state.size.value = Math.trunc(pageSize)
      }
      return load(kind, 'reset')
    },
    cancelUploads: uploads.cancelUnconfirmed,
    clearFinishedUploads: uploads.clearFinished,
    abort: uploads.abort,
    ...createReads(state, load),
    ...writes,
    remove,
    upload:
      options.insertUploadedRows === false ? uploads.enqueue : writes.upload,
  }
}
