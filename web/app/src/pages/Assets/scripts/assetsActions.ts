/**
 * @fileoverview 素材库页的通用素材动作集合：复制引用、下载原件、重命名、删除、重压与详情面绑定。
 */
import { assetUrl } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'
import { ref } from 'vue'
import type { Ref } from 'vue'

import type { Asset } from '@/api/assets'
import { ASSET_BASE_URL } from '@/config/app'
import type { AssetLibrary } from '@/features/assets/useAssetLibrary'
import { copyText } from '@/utils/clipboard'
import { downloadUrl } from '@/utils/downloadJson'

/** 素材库页面的列表与详情操作集合。 */
export interface AssetsActions {
  detailError: Ref<string>
  copyRef: (row: Asset) => Promise<void>
  download: (row: Asset) => void
  rename: (name: string) => Promise<void>
  remove: (row: Asset) => Promise<void>
  copyDetail: () => void
  downloadDetail: () => void
  removeDetail: () => void
  announce: (message: string) => void
  isRenaming: Ref<boolean>
  isRemoving: Ref<boolean>
  isRecompressing: Ref<boolean>
  recompressDetail: () => void
  replaced: (asset: Asset) => void
}

/**
 * 装上这一页的动作。
 * @param library 素材库状态
 * @param detail 当前正看详情的素材
 */
export function createAssetsActions(
  library: AssetLibrary,
  detail: Ref<Asset | null>,
): AssetsActions {
  const toast = useToast()
  const confirm = useConfirm()
  const detailError = ref('')
  const isRenaming = ref(false)
  const isRemoving = ref(false)
  const isRecompressing = ref(false)
  const detailActions = { library, detail, detailError, toast }

  /**
   * 复制指定素材的引用地址并提示结果。
   * @param row 目标素材
   */
  async function copyRef(row: Asset): Promise<void> {
    if (await copyText(row.ref)) toast.success('引用已复制')
    else toast.error('复制失败，请手动选择并复制。')
  }

  /**
   * 触发指定素材的原件下载。
   * @param row 目标素材
   */
  function download(row: Asset): void {
    downloadUrl(assetUrl(ASSET_BASE_URL, row.kind, row.ref), row.name)
  }

  /**
   * 确认并删除指定素材。
   * @param row 目标素材
   */
  const remove = (row: Asset): Promise<void> =>
    removeOne(detailActions, confirm, isRemoving, row)

  /**
   * 将按行执行的动作封装为作用于当前详情项的无参回调。
   * @param act 按行的动作
   */
  function onDetail(act: (row: Asset) => unknown): () => void {
    return () => {
      const row = detail.value
      if (row !== null) void act(row)
    }
  }

  return {
    detailError,
    replaced: (asset) => acceptReplacement(library, detail, toast, asset),
    copyRef,
    download,
    rename: (name) => renameDetail(detailActions, isRenaming, name),
    remove,
    copyDetail: onDetail(copyRef),
    downloadDetail: onDetail(download),
    removeDetail: onDetail(remove),
    announce: (message) => toast.success(message),
    isRenaming,
    isRemoving,
    isRecompressing,
    recompressDetail: onDetail((row) =>
      recompressOne(detailActions, isRecompressing, row),
    ),
  }
}

/** 详情操作函数共享的依赖上下文。 */
interface DetailActionDeps {
  library: AssetLibrary
  detail: Ref<Asset | null>
  detailError: Ref<string>
  toast: ReturnType<typeof useToast>
}

/**
 * 仅当详情仍指向目标素材时更新详情错误提示。
 * @param deps 详情状态依赖
 * @param assetId 目标素材标识
 * @param message 错误消息
 */
function setDetailError(
  deps: DetailActionDeps,
  assetId: string,
  message: string,
): void {
  if (deps.detail.value?.id === assetId) deps.detailError.value = message
}

/**
 * 修改当前详情的显示名。
 * @param deps 详情状态
 * @param isRenaming 改名请求是否在途
 * @param name 新显示名
 */
async function renameDetail(
  deps: DetailActionDeps,
  isRenaming: Ref<boolean>,
  name: string,
): Promise<void> {
  const target = deps.detail.value
  if (target === null || isRenaming.value) return
  isRenaming.value = true
  setDetailError(deps, target.id, '')
  try {
    if (!(await deps.library.rename(target.id, name))) {
      setDetailError(deps, target.id, deps.library.error.value)
      return
    }
    if (deps.detail.value?.id === target.id) {
      deps.detail.value = { ...deps.detail.value, name }
    }
    deps.toast.success('素材名称已更新')
  } finally {
    isRenaming.value = false
  }
}

/**
 * 确认删除指定素材。
 * @param deps 详情状态
 * @param confirm 确认框
 * @param isRemoving 删除操作是否在进行中
 * @param row 待删素材
 */
async function removeOne(
  deps: DetailActionDeps,
  confirm: ReturnType<typeof useConfirm>,
  isRemoving: Ref<boolean>,
  row: Asset,
): Promise<void> {
  if (isRemoving.value) return
  isRemoving.value = true
  try {
    if (!(await askToDelete(confirm, row))) return
    setDetailError(deps, row.id, '')
    await deps.library.remove(row.id)
    if (deps.library.error.value !== '') {
      setDetailError(deps, row.id, deps.library.error.value)
      return
    }
    if (deps.detail.value?.id === row.id) deps.detail.value = null
    deps.toast.success('素材已删除')
  } finally {
    isRemoving.value = false
  }
}

/**
 * 弹出删除素材的二次确认提示。
 * @param confirm 确认框
 * @param row 要删的素材
 */
function askToDelete(
  confirm: ReturnType<typeof useConfirm>,
  row: Asset,
): Promise<boolean> {
  return confirm.ask({
    title: '删除素材',
    message:
      `「${row.name}」会永久删除。系统无法核实全部引用。` +
      '删除后，引用该素材的大屏和孪生场景将无法加载此素材。',
    confirmText: '删除',
    danger: true,
  })
}

/**
 * 请求将指定素材重新加入压缩队列。
 * @param deps 详情状态
 * @param isRecompressing 重压请求是否在途
 * @param row 要重压的素材
 */
async function recompressOne(
  deps: DetailActionDeps,
  isRecompressing: Ref<boolean>,
  row: Asset,
): Promise<void> {
  if (isRecompressing.value) return
  isRecompressing.value = true
  setDetailError(deps, row.id, '')
  try {
    const saved = await deps.library.recompress(row.id)
    if (saved === null) {
      setDetailError(deps, row.id, deps.library.error.value)
      return
    }
    if (deps.detail.value?.id === row.id) deps.detail.value = saved
    deps.toast.success('已排进压缩队列，压好会自动出现')
  } finally {
    isRecompressing.value = false
  }
}

/**
 * 用替换后的素材记录更新列表与当前详情。
 * @param library 素材库状态
 * @param detail 当前详情引用
 * @param toast 消息提示器
 * @param asset 替换后的素材
 */
function acceptReplacement(
  library: AssetLibrary,
  detail: Ref<Asset | null>,
  toast: ReturnType<typeof useToast>,
  asset: Asset,
): void {
  library.assets.value = library.assets.value.map((item) =>
    item.id === asset.id ? asset : item,
  )
  if (detail.value?.id === asset.id) detail.value = asset
  toast.success('模型已替换，名称与引用保持不变')
}
