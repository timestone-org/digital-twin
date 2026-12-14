/**
 * @fileoverview 素材库页上按一下就发生一件事的那几个动作：复制引用、下载原件、
 * 改名、删除，以及它们在详情面上的无参版本。
 *
 * 从 `useAssetsPage.ts` 分出来是为了把那个组合式压回 50 行的函数上限。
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

export interface AssetsActions {
  detailError: Ref<string>
  copyRef: (row: Asset) => Promise<void>
  download: (row: Asset) => void
  rename: (name: string) => Promise<void>
  remove: (row: Asset) => Promise<void>
  /** 详情面上的三个动作，落在当前正看的那一个上。 */
  copyDetail: () => void
  downloadDetail: () => void
  removeDetail: () => void
  /** 报一句成功。上传那一段也用它，免得两处各拿一个 toast。 */
  announce: (message: string) => void
  /** 重压请求在途。 */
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
  const isRecompressing = ref(false)
  const detailActions = { library, detail, detailError, toast }

  async function copyRef(row: Asset): Promise<void> {
    if (await copyText(row.ref)) toast.success('引用已复制')
    else toast.error('复制失败，请手动选择并复制。')
  }

  function download(row: Asset): void {
    downloadUrl(assetUrl(ASSET_BASE_URL, row.kind, row.ref), row.name)
  }

  const remove = (row: Asset): Promise<void> =>
    removeOne(detailActions, confirm, row)

  /**
   * 把一个按行的动作包成「作用在当前详情上」的无参回调。
   * ⚠ 包一层而不是让模板写 `detail && act(detail)`：模板里的那种写法在
   * `detail` 为 null 时求值成 null，看着像什么都没做，实际是**表达式的值**
   * 被当成了事件处理器的返回值——真出问题时一句报错都没有。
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
    rename: (name) => renameDetail(detailActions, name),
    remove,
    copyDetail: onDetail(copyRef),
    downloadDetail: onDetail(download),
    removeDetail: onDetail(remove),
    announce: (message) => toast.success(message),
    isRecompressing,
    recompressDetail: onDetail((row) =>
      recompressOne(detailActions, isRecompressing, row),
    ),
  }
}

interface DetailActionDeps {
  library: AssetLibrary
  detail: Ref<Asset | null>
  detailError: Ref<string>
  toast: ReturnType<typeof useToast>
}

function setDetailError(
  deps: DetailActionDeps,
  assetId: string,
  message: string,
): void {
  if (deps.detail.value?.id === assetId) deps.detailError.value = message
}

/** 修改当前详情的显示名。 @param deps 详情状态 @param name 新显示名 */
async function renameDetail(
  deps: DetailActionDeps,
  name: string,
): Promise<void> {
  const target = deps.detail.value
  if (target === null) return
  setDetailError(deps, target.id, '')
  if (!(await deps.library.rename(target.id, name))) {
    setDetailError(deps, target.id, deps.library.error.value)
    return
  }
  if (deps.detail.value?.id === target.id) {
    deps.detail.value = { ...deps.detail.value, name }
  }
  deps.toast.success('素材名称已更新')
}

/** 确认删除指定素材。 @param deps 详情状态 @param confirm 确认框 @param row 待删素材 */
async function removeOne(
  deps: DetailActionDeps,
  confirm: ReturnType<typeof useConfirm>,
  row: Asset,
): Promise<void> {
  if (!(await askToDelete(confirm, row))) return
  setDetailError(deps, row.id, '')
  await deps.library.remove(row.id)
  if (deps.library.error.value !== '') {
    setDetailError(deps, row.id, deps.library.error.value)
    return
  }
  if (deps.detail.value?.id === row.id) deps.detail.value = null
  deps.toast.success('素材已删除')
}

/**
 * 删素材的二次确认。
 * ⚠ 措辞里必须写清「不检查有没有人在用」：删除刻意不扫配置（引用可出现在任意
 * 嵌套层），引用它的大屏只会显示「取不到」，不会有任何一处报错。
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
 * 把各档打回待压缩并重新排队。
 * ⚠ 在途时直接返回：连点两下会排两次队，而 worker 那边是幂等的、第二次纯属浪费。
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

/** 更新素材列表和当前详情，保留已有分页。 */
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
