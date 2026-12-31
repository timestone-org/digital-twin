/** @fileoverview 素材库页面的筛选、上传、详情深链和特效工作台切换状态。 */
import {
  PERMISSION_CODES,
  type AssetKind,
  type DtDataViewEmpty,
  type DtSegmentedOption,
  type ModelEffect,
} from '@dt/contracts'
import { useToast } from '@dt/ui'
import {
  computed,
  inject,
  nextTick,
  onScopeDispose,
  ref,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'
import { routeLocationKey, routerKey } from 'vue-router'

import { getAsset, type Asset } from '@/api/assets'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  useAssetLibrary,
  type AssetLibrary,
} from '@/features/assets/useAssetLibrary'
import { useAuthStore } from '@/stores/auth'
import { createAssetsActions, type AssetsActions } from './assetsActions'
import {
  ASSET_GALLERY_CONFIG,
  assetEmpty,
  assetKindOptions,
} from './assetsView'
import {
  readAssetKind,
  useAssetFilters,
  type AssetFilters,
} from './useAssetFilters'
import { useVariantPolling } from './useVariantPolling'

/** 素材库中特效工作台的打开状态与目标模型上下文。 */
export interface EffectWorkspaceState {
  open: boolean
  asset: Asset | null
  effect: ModelEffect | null
  returnToModelId: string | null
}

/** 素材库页面组合式函数对外暴露的状态与操作接口。 */
export interface AssetsPage extends AssetsActions, AssetFilters {
  library: AssetLibrary
  detail: Ref<Asset | null>
  workspace: Ref<EffectWorkspaceState>
  canManage: ComputedRef<boolean>
  canManagePlugins: ComputedRef<boolean>
  kindOptions: ComputedRef<DtSegmentedOption[]>
  kindLabel: ComputedRef<string>
  detailKindLabel: ComputedRef<string>
  cardMinWidth: ComputedRef<string>
  pageSizeOptions: ComputedRef<readonly number[]>
  empty: ComputedRef<DtDataViewEmpty>
  setPageSize: (nextSize: number) => Promise<void>
  addFiles: (files: File[]) => Promise<void>
  openDetail: (row: Asset) => void
  closeDetail: () => void
  openEffectWorkspace: (effect: ModelEffect | null) => Promise<void>
  closeEffectWorkspace: () => Promise<void>
  openModelById: (modelId: string) => void
}

/** 创建素材详情与路由参数之间的同步逻辑。 @param deps 列表、详情、工作台与销毁状态依赖 */
function createDetailSync(deps: {
  library: AssetLibrary
  detail: Ref<Asset | null>
  workspace: Ref<EffectWorkspaceState>
  detailError: Ref<string>
  isDisposed: () => boolean
}) {
  const toast = useToast()
  const route = inject(routeLocationKey, null)
  const router = inject(routerKey, null)
  const detailFetch = useRacedFetch()
  /** 清除路由查询参数中的素材深链标识。 */
  function clearAssetIdQuery(): void {
    if (route === null || router === null || route.name !== 'assets') return
    if (route.query.assetId === undefined) return
    const query = { ...route.query }
    delete query.assetId
    void router.replace({ query })
  }
  /** 按素材 ID 加载并打开深链指向的素材详情。 @param assetId 目标素材 ID */
  async function loadDeepLinkedAsset(assetId: string): Promise<void> {
    const existing = deps.library.assets.value.find(
      (item) => item.id === assetId,
    )
    if (existing !== undefined) {
      deps.detailError.value = ''
      deps.detail.value = existing
      return
    }
    await detailFetch.run((signal) => getAsset(assetId, signal), {
      ok: (loaded) => {
        if (deps.isDisposed() || deps.workspace.value.open) return
        deps.detailError.value = ''
        deps.detail.value = loaded
      },
      fail: (caught) => {
        if (!deps.isDisposed()) {
          toast.error(
            caught instanceof Error ? caught.message : '加载指定素材失败',
          )
        }
      },
      settled: () => undefined,
    })
  }

  watch(
    () => route?.query.assetId,
    (raw) => {
      const assetId = typeof raw === 'string' ? raw.trim() : ''
      if (assetId === '' || deps.workspace.value.open) return
      if (deps.detail.value?.id === assetId) return
      void loadDeepLinkedAsset(assetId)
    },
    { immediate: true },
  )

  return { route, router, detailFetch, clearAssetIdQuery, loadDeepLinkedAsset }
}

/** 创建详情弹窗与特效工作台之间的切换操作。 @param deps 详情、工作台与请求取消依赖 */
function createWorkspaceTransition(deps: {
  library: AssetLibrary
  detail: Ref<Asset | null>
  workspace: Ref<EffectWorkspaceState>
  detailError: Ref<string>
  cancelDetailFetch: () => void
  isDisposed: () => boolean
}) {
  /** 关闭详情弹窗并打开指定特效的工作台。 @param effect 待编辑的模型特效方案 */
  async function openEffectWorkspace(
    effect: ModelEffect | null,
  ): Promise<void> {
    const target = deps.detail.value
    if (target === null) return
    deps.cancelDetailFetch()
    deps.detail.value = null
    await nextTick()
    if (deps.isDisposed()) return
    deps.workspace.value = {
      open: true,
      asset: target,
      effect,
      returnToModelId: target.id,
    }
  }
  /** 关闭特效工作台并回到来源模型的详情弹窗。 */
  async function closeEffectWorkspace(): Promise<void> {
    const returnId = deps.workspace.value.returnToModelId
    const prevAsset = deps.workspace.value.asset
    deps.workspace.value = {
      open: false,
      asset: null,
      effect: null,
      returnToModelId: null,
    }
    await nextTick()
    if (deps.isDisposed() || returnId === null) return
    const fresh =
      deps.library.assets.value.find((item) => item.id === returnId) ??
      prevAsset
    if (fresh !== null) {
      deps.detailError.value = ''
      deps.detail.value = fresh
    }
  }

  return { openEffectWorkspace, closeEffectWorkspace }
}

/** 返回各类素材的默认每页条数配置。 */
function defaultPageSizes(): Record<AssetKind, number> {
  return {
    image: ASSET_GALLERY_CONFIG.image.defaultPageSize,
    icon: ASSET_GALLERY_CONFIG.icon.defaultPageSize,
    model: ASSET_GALLERY_CONFIG.model.defaultPageSize,
  }
}

/** 计算素材网格卡片宽度、分页选项与每页条数更新动作。 @param library 素材库实例 @param kind 当前素材类型 @param pageSizeByKind 各类型每页条数映射 */
function createGalleryDensity(
  library: AssetLibrary,
  kind: Ref<AssetKind>,
  pageSizeByKind: Ref<Record<AssetKind, number>>,
) {
  const gridKind = computed<AssetKind>(() => {
    const first = library.assets.value[0]
    return library.isLoading.value && first !== undefined
      ? first.kind
      : kind.value
  })
  const cardMinWidth = computed(
    () => ASSET_GALLERY_CONFIG[gridKind.value].cardMinWidth,
  )
  const pageSizeOptions = computed(
    () => ASSET_GALLERY_CONFIG[kind.value].pageSizeOptions,
  )
  /** 更新当前素材类型的每页条数并重新分页。 @param nextSize 新的每页条数 */
  async function setPageSize(nextSize: number): Promise<void> {
    if (nextSize <= 0) return
    pageSizeByKind.value = { ...pageSizeByKind.value, [kind.value]: nextSize }
    await library.setSize(nextSize)
  }
  return { cardMinWidth, pageSizeOptions, setPageSize }
}
/** 创建页面级上传与按 ID 打开模型的处理函数。 @param deps 素材库、权限、路由与提示依赖 */
function createPageHandlers(deps: {
  library: AssetLibrary
  kind: Ref<AssetKind>
  canManage: ComputedRef<boolean>
  selectKind: (next: string) => void
  announce: (text: string) => void
  sync: ReturnType<typeof createDetailSync>
  isDisposed: () => boolean
}) {
  /** 上传选中的素材文件并在成功后刷新当前列表。 @param files 待上传文件列表 */
  async function addFiles(files: File[]): Promise<void> {
    const uploadKind = deps.kind.value
    if (!deps.canManage.value || deps.library.isUploading.value) return
    deps.library.error.value = ''
    const saved = await deps.library.upload(uploadKind, files)
    if (deps.isDisposed() || saved.length === 0) return
    deps.announce(`已上传 ${saved.length} 个素材`)
    if (deps.kind.value === uploadKind)
      await deps.library.reload(deps.kind.value)
  }
  /** 切换到模型分类并打开指定模型的详情弹窗。 @param modelId 目标模型 ID */
  function openModelById(modelId: string): void {
    deps.selectKind('model')
    if (
      deps.sync.route !== null &&
      deps.sync.router !== null &&
      deps.sync.route.name === 'assets'
    ) {
      void deps.sync.router.replace({
        query: { ...deps.sync.route.query, kind: 'model', assetId: modelId },
      })
      return
    }
    void deps.sync.loadDeepLinkedAsset(modelId)
  }
  return { addFiles, openModelById }
}

/** 管理素材库页面的筛选、上传、详情深链与特效工作台切换状态。 */
export function useAssetsPage(): AssetsPage {
  const auth = useAuthStore()
  const route = inject(routeLocationKey, null)
  const pageSizeByKind = ref<Record<AssetKind, number>>(defaultPageSizes())
  const library = useAssetLibrary({
    insertUploadedRows: false,
    paginationMode: 'page',
    pageSize: pageSizeByKind.value[readAssetKind(route?.query)],
  })
  const filters = useAssetFilters(
    library,
    (nextKind) => pageSizeByKind.value[nextKind],
  )
  const { kind } = filters
  const detail = ref<Asset | null>(null)
  const workspace = ref<EffectWorkspaceState>({
    open: false,
    asset: null,
    effect: null,
    returnToModelId: null,
  })
  const actions = createAssetsActions(library, detail)
  const kindOptions = computed(() => assetKindOptions(library.kinds.value))
  const canManage = computed(() => auth.can([PERMISSION_CODES.assetManage]))
  const canManagePlugins = computed(() =>
    auth.can([PERMISSION_CODES.effectPluginManage]),
  )
  const density = createGalleryDensity(library, kind, pageSizeByKind)
  let disposed = false
  useVariantPolling(detail, library.assets)

  const sync = createDetailSync({
    library,
    detail,
    workspace,
    detailError: actions.detailError,
    isDisposed: () => disposed,
  })
  const transition = createWorkspaceTransition({
    library,
    detail,
    workspace,
    detailError: actions.detailError,
    cancelDetailFetch: () => sync.detailFetch.cancel(),
    isDisposed: () => disposed,
  })
  const handlers = createPageHandlers({
    library,
    kind,
    canManage,
    selectKind: filters.selectKind,
    announce: actions.announce,
    sync,
    isDisposed: () => disposed,
  })
  onScopeDispose(() => {
    disposed = true
    sync.detailFetch.cancel()
  })
  /** 返回指定素材分类对应的显示名称。 @param value 素材分类标识 */
  function labelOf(value: AssetKind): string {
    return (
      kindOptions.value.find((option) => option.value === value)?.label ?? value
    )
  }
  return {
    library,
    ...filters,
    detail,
    workspace,
    canManage,
    canManagePlugins,
    kindOptions,
    kindLabel: computed(() => labelOf(kind.value)),
    detailKindLabel: computed(() => labelOf(detail.value?.kind ?? kind.value)),
    ...density,
    empty: computed(() => assetEmpty(kind.value, library.keyword.value)),
    ...handlers,
    openDetail: (row) => {
      actions.detailError.value = ''
      detail.value = row
    },
    closeDetail: () => {
      sync.detailFetch.cancel()
      detail.value = null
      sync.clearAssetIdQuery()
    },
    ...transition,
    ...actions,
  }
}
