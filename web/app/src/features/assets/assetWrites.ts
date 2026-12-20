/**
 * @fileoverview 提供素材库的上传、重命名、重新压缩与删除写操作，并同步更新当前列表状态。
 */
import type { AssetKind } from '@dt/contracts'

import type { Asset } from '@/api/assets'
import { deleteAsset, recompressAsset, renameAsset } from '@/api/assets'
import { messageOf } from './assetLoading'
import type { LibraryState } from './assetLoading'
import type { AssetUploads } from './assetUploads'

/** 素材库列表写入操作集合。 */
export interface LibraryWrites {
  upload: (kind: AssetKind, files: readonly File[]) => Promise<Asset[]>
  rename: (assetId: string, name: string) => Promise<boolean>
  recompress: (assetId: string) => Promise<Asset | null>
  remove: (assetId: string) => Promise<void>
}

/**
 * 调用素材更新接口并将结果替换回当前列表。
 * @param state 素材库状态
 * @param assetId 目标素材标识
 * @param call 素材更新请求回调
 * @param fallback 默认错误提示文案
 */
async function patchOne(
  state: LibraryState,
  assetId: string,
  call: () => Promise<Asset>,
  fallback: string,
): Promise<Asset | null> {
  state.error.value = ''
  try {
    const saved = await call()
    state.assets.value = state.assets.value.map((item) =>
      item.id === assetId ? saved : item,
    )
    return saved
  } catch (caught) {
    state.error.value = messageOf(caught, fallback)
    return null
  }
}

/**
 * 创建素材库写入操作集合并原地同步列表状态。
 * @param state 素材库状态
 * @param uploads 上传队列实例
 */
export function createWrites(
  state: LibraryState,
  uploads: AssetUploads,
): LibraryWrites {
  /**
   * 上传一批素材并将匹配当前类型的成功项插入列表头部。
   * @param kind 素材类型
   * @param files 待上传文件列表
   */
  async function upload(
    kind: AssetKind,
    files: readonly File[],
  ): Promise<Asset[]> {
    state.error.value = ''
    const saved = await uploads.enqueue(kind, files)
    if (kind === state.activeKind.value && saved.length > 0) {
      state.assets.value = [...saved, ...state.assets.value]
    }
    return saved
  }

  /**
   * 重命名指定素材并返回是否成功。
   * @param assetId 目标素材标识
   * @param name 新显示名称
   */
  const rename = async (assetId: string, name: string): Promise<boolean> =>
    (await patchOne(
      state,
      assetId,
      () => renameAsset(assetId, name),
      '改名失败',
    )) !== null

  /**
   * 将指定素材重新加入压缩队列并返回更新后的素材。
   * @param assetId 目标素材标识
   */
  const recompress = (assetId: string): Promise<Asset | null> =>
    patchOne(state, assetId, () => recompressAsset(assetId), '排压缩队列失败')

  /**
   * 删除指定素材并更新当前列表与已加载偏移量。
   * @param assetId 目标素材标识
   */
  async function remove(assetId: string): Promise<void> {
    state.error.value = ''
    try {
      await deleteAsset(assetId)
      const wasLoaded = state.assets.value.some((item) => item.id === assetId)
      state.assets.value = state.assets.value.filter(
        (item) => item.id !== assetId,
      )
      if (wasLoaded) state.loaded.value = Math.max(0, state.loaded.value - 1)
    } catch (caught) {
      state.error.value = messageOf(caught, '删除失败')
    }
  }

  return { upload, rename, recompress, remove }
}
