/**
 * @fileoverview 素材库的状态：按类型与关键词分页列，上传、改名、删除。
 *
 * ⚠ 上传要能中止：一个几百 MB 的模型传到一半用户关掉弹窗，不中止的话它会
 * 继续跑到完，然后往一个已经卸载的组件上写状态。
 * 加载与分页在 `assetLoading.ts`（含列表的竞态防护），上传队列在
 * `assetUploads.ts`；这里只把三者接成一份对外的面。
 */
import type { AssetKind } from '@dt/contracts'
import { computed, onUnmounted, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'

import type { Asset, AssetKindSpec } from '@/api/assets'
import { createLoader } from './assetLoading'
import type { AssetListFailure, LibraryState, LoadMode } from './assetLoading'
import { createUploads } from './assetUploads'
import type { UploadJob } from './assetUploads'
import { createWrites } from './assetWrites'

/** 取一页的动作，由 `createLoader` 造出来。 */
type Load = (kind: AssetKind, mode: LoadMode) => Promise<void>

export interface AssetLibrary {
  assets: Ref<readonly Asset[]>
  kinds: Ref<readonly AssetKindSpec[]>
  /** 当前类型的登记信息；还没加载过为 null。 */
  spec: ComputedRef<AssetKindSpec | null>
  isLoading: Ref<boolean>
  listFailure: Ref<AssetListFailure | null>
  isUploading: ComputedRef<boolean>
  /** 上传队列，给界面画进度用。 */
  uploads: Ref<readonly UploadJob[]>
  finishedUploads: ComputedRef<number>
  error: Ref<string>
  /** 当前的名字关键词，只读；改它走 `search()`。 */
  keyword: Ref<string>
  /** 服务端那边还有没有下一页。 */
  hasMore: Ref<boolean>
  reload: (kind: AssetKind, keyword?: string) => Promise<void>
  /** 按原筛选与页偏移重试上一次列表读取。 */
  retry: () => Promise<void>
  /** 换关键词并从第一页重来。 */
  search: (keyword: string) => Promise<void>
  /** 接着往下取一页。没有下一页或正在取时什么都不做。 */
  loadMore: () => Promise<void>
  upload: (kind: AssetKind, files: readonly File[]) => Promise<Asset[]>
  cancelUploads: () => void
  clearFinishedUploads: () => void
  /** 改显示名；成了回 true，失败时原因落在 `error` 上。 */
  rename: (assetId: string, name: string) => Promise<boolean>
  /** 把各档打回待压缩并重新排队；回换好的那一行，失败给 null。 */
  recompress: (assetId: string) => Promise<Asset | null>
  remove: (assetId: string) => Promise<void>
  /** 中止在途上传；关闭弹窗与卸载时都要调。 */
  abort: () => void
}

function emptyState(): LibraryState {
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
  }
}

/**
 * 按当前筛选读取素材列表。
 * @param state 素材库状态
 * @param load 取一页
 */
function createReads(
  state: LibraryState,
  load: Load,
): Pick<AssetLibrary, 'retry' | 'search' | 'loadMore'> {
  return {
    retry: async () => {
      const kind = state.activeKind.value
      const failure = state.listFailure.value
      if (kind === null || failure === null || state.isLoading.value) return
      await load(kind, failure.mode)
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
  }
}

/** 装一份素材库状态。 @param options 是否把新上传的素材直接插入当前列表 */
export function useAssetLibrary(
  options: { insertUploadedRows?: boolean } = {},
): AssetLibrary {
  const state = emptyState()
  const uploads = createUploads()
  const load = createLoader(state)
  const writes = createWrites(state, uploads)

  onUnmounted(uploads.abort)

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
    reload: (kind, keyword = state.keyword.value) => {
      state.keyword.value = keyword.trim()
      return load(kind, 'reset')
    },
    cancelUploads: uploads.cancelUnconfirmed,
    clearFinishedUploads: uploads.clearFinished,
    abort: uploads.abort,
    ...createReads(state, load),
    ...writes,
    upload:
      options.insertUploadedRows === false ? uploads.enqueue : writes.upload,
  }
}
