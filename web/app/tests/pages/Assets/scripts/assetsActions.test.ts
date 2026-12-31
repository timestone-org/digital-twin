/**
 * @fileoverview 素材库页动作契约：复制引用、下载原件、改名、删除、重压与替换更新。
 */
import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Asset } from '@/api/assets'
import type { AssetLibrary } from '@/features/assets/useAssetLibrary'

const toast = { success: vi.fn(), error: vi.fn() }
const confirm = { ask: vi.fn() }

vi.mock('@dt/ui', () => ({
  useToast: () => toast,
  useConfirm: () => confirm,
}))

import * as clipboard from '@/utils/clipboard'
import * as downloadMod from '@/utils/downloadJson'
import { createAssetsActions } from '@/pages/Assets/scripts/assetsActions'

/**
 * 构造测试用素材对象。
 * @param id 素材标识
 * @param name 素材名称
 */
function makeAsset(id = 'a-1', name = '冷机模型'): Asset {
  return {
    id,
    ref: `asset:${id}`,
    kind: 'model',
    name,
    contentType: 'model/gltf-binary',
    sizeBytes: 1024,
    checksum: 'sha',
    createdAt: '2026-01-01T00:00:00Z',
    createdBy: 'ops',
    variants: [],
  }
}

afterEach(() => {
  toast.success.mockReset()
  toast.error.mockReset()
  confirm.ask.mockReset()
  vi.restoreAllMocks()
})

/** 验证素材库动作集合的业务契约。 */
describe('createAssetsActions', () => {
  /** 创建素材库动作测试上下文。 */
  function setup() {
    const asset = makeAsset()
    const assets = ref<Asset[]>([asset, makeAsset('a-2', '水泵')])
    const error = ref('')
    const rename = vi.fn().mockResolvedValue(true)
    const remove = vi.fn().mockResolvedValue(undefined)
    const recompress = vi.fn().mockResolvedValue(makeAsset('a-1', '已重压'))
    const library = {
      assets,
      error,
      rename,
      remove,
      recompress,
    } as unknown as AssetLibrary
    const detail = ref<Asset | null>(asset)
    const actions = createAssetsActions(library, detail)
    return { asset, assets, error, rename, remove, recompress, detail, actions }
  }

  /** 验证复制、下载、公告与替换会按预期更新详情与列表。 */
  it('复制、下载、公告与替换行为按契约更新详情与列表', async () => {
    const ctx = setup()
    vi.spyOn(clipboard, 'copyText')
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    const dlSpy = vi
      .spyOn(downloadMod, 'downloadUrl')
      .mockImplementation(() => undefined)

    await ctx.actions.copyRef(ctx.asset)
    expect(toast.success).toHaveBeenCalledWith('引用已复制')
    await ctx.actions.copyRef(ctx.asset)
    expect(toast.error).toHaveBeenCalledWith('复制失败，请手动选择并复制。')

    ctx.actions.downloadDetail()
    expect(dlSpy).toHaveBeenCalledTimes(1)

    ctx.actions.announce('上传完成')
    expect(toast.success).toHaveBeenCalledWith('上传完成')

    const replaced = makeAsset('a-1', '替换后')
    ctx.actions.replaced(replaced)
    expect(ctx.detail.value).toEqual(replaced)
    expect(ctx.assets.value[0]).toEqual(replaced)
  })

  /** 验证改名、删除与重压覆盖成功、取消、失败及空详情分支。 */
  it('改名、删除和重压覆盖成功、取消、失败与并发防重入路径', async () => {
    const ctx = setup()

    await ctx.actions.rename('新冷机')
    expect(ctx.detail.value?.name).toBe('新冷机')

    ctx.rename.mockResolvedValueOnce(false)
    ctx.error.value = '名称重复'
    await ctx.actions.rename('重复名')
    expect(ctx.actions.detailError.value).toBe('名称重复')

    ctx.actions.recompressDetail()
    await Promise.resolve()
    await Promise.resolve()
    expect(ctx.recompress).toHaveBeenCalledTimes(1)

    ctx.recompress.mockResolvedValueOnce(null)
    ctx.error.value = '队列满'
    ctx.actions.recompressDetail()
    await Promise.resolve()
    await Promise.resolve()
    expect(ctx.actions.detailError.value).toBe('队列满')

    confirm.ask.mockResolvedValueOnce(false)
    await ctx.actions.remove(ctx.asset)
    expect(ctx.remove).not.toHaveBeenCalled()

    confirm.ask.mockResolvedValueOnce(true)
    ctx.error.value = '删除受限'
    await ctx.actions.remove(ctx.asset)
    expect(ctx.actions.detailError.value).toBe('删除受限')

    confirm.ask.mockResolvedValueOnce(true)
    ctx.error.value = ''
    await ctx.actions.remove(ctx.asset)
    expect(ctx.detail.value).toBeNull()

    await ctx.actions.rename('noop')
    ctx.actions.copyDetail()
    ctx.actions.removeDetail()
    expect(ctx.rename).toHaveBeenCalledTimes(2)
  })

  /** 验证重命名与删除在进行中时阻断重复并发调用并在结束后释放忙碌态。 */
  it('改名与删除在途时防重入并暴露忙碌状态，结束后复位', async () => {
    const ctx = setup()
    let finishRename: ((ok: boolean) => void) | undefined
    ctx.rename.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishRename = resolve
        }),
    )

    const firstRename = ctx.actions.rename('冷机一号')
    expect(ctx.actions.isRenaming.value).toBe(true)
    await ctx.actions.rename('冷机二号')
    expect(ctx.rename).toHaveBeenCalledTimes(1)
    finishRename?.(true)
    await firstRename
    expect(ctx.actions.isRenaming.value).toBe(false)
    expect(ctx.detail.value?.name).toBe('冷机一号')

    let finishConfirm: ((accepted: boolean) => void) | undefined
    confirm.ask.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishConfirm = resolve
        }),
    )
    const canceledRemove = ctx.actions.remove(ctx.asset)
    expect(ctx.actions.isRemoving.value).toBe(true)
    await ctx.actions.remove(ctx.asset)
    expect(confirm.ask).toHaveBeenCalledTimes(1)
    finishConfirm?.(false)
    await canceledRemove
    expect(ctx.actions.isRemoving.value).toBe(false)
    expect(ctx.remove).not.toHaveBeenCalled()

    let finishRemove: (() => void) | undefined
    confirm.ask.mockResolvedValueOnce(true)
    ctx.remove.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishRemove = resolve
        }),
    )
    const pendingRemove = ctx.actions.remove(ctx.asset)
    await Promise.resolve()
    await Promise.resolve()
    expect(ctx.actions.isRemoving.value).toBe(true)
    await ctx.actions.remove(ctx.asset)
    expect(ctx.remove).toHaveBeenCalledTimes(1)
    finishRemove?.()
    await pendingRemove
    expect(ctx.actions.isRemoving.value).toBe(false)
    expect(ctx.detail.value).toBeNull()
  })
})
