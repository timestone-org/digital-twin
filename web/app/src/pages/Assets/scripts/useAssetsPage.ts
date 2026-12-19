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

export interface EffectWorkspaceState {
  open: boolean
  asset: Asset | null
  effect: ModelEffect | null
  returnToModelId: string | null
}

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

  function clearAssetIdQuery(): void {
    if (route === null || router === null || route.name !== 'assets') return
    if (route.query.assetId === undefined) return
    const query = { ...route.query }
    delete query.assetId
    void router.replace({ query })
  }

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

function createWorkspaceTransition(deps: {
  library: AssetLibrary
  detail: Ref<Asset | null>
  workspace: Ref<EffectWorkspaceState>
  detailError: Ref<string>
  cancelDetailFetch: () => void
  isDisposed: () => boolean
}) {
  async function openEffectWorkspace(
    effect: ModelEffect | null,
  ): Promise<void> {
    const target = deps.detail.value
    if (target === null) return
    deps.cancelDetailFetch()
    // ⚠ 先卸载详情弹窗释放首个 WebGL 上下文，下一帧再挂入统一特效工作台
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

function defaultPageSizes(): Record<AssetKind, number> {
  return {
    image: ASSET_GALLERY_CONFIG.image.defaultPageSize,
    icon: ASSET_GALLERY_CONFIG.icon.defaultPageSize,
    model: ASSET_GALLERY_CONFIG.model.defaultPageSize,
  }
}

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
  async function setPageSize(nextSize: number): Promise<void> {
    if (nextSize <= 0) return
    pageSizeByKind.value = { ...pageSizeByKind.value, [kind.value]: nextSize }
    await library.setSize(nextSize)
  }
  return { cardMinWidth, pageSizeOptions, setPageSize }
}

function createPageHandlers(deps: {
  library: AssetLibrary
  kind: Ref<AssetKind>
  canManage: ComputedRef<boolean>
  selectKind: (next: string) => void
  announce: (text: string) => void
  sync: ReturnType<typeof createDetailSync>
  isDisposed: () => boolean
}) {
  async function addFiles(files: File[]): Promise<void> {
    const uploadKind = deps.kind.value
    if (!deps.canManage.value || deps.library.isUploading.value) return
    deps.library.error.value = ''
    const saved = await deps.library.upload(uploadKind, files)
    if (deps.isDisposed() || saved.length === 0) return
    deps.announce(`已上传 ${saved.length} 个素材`)
    // 按当前筛选重取，避免新上传的素材混入搜索结果或改变后续分页边界。
    if (deps.kind.value === uploadKind)
      await deps.library.reload(deps.kind.value)
  }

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

/** 装一页素材库。 */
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
