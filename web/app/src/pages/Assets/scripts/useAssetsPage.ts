/** @fileoverview 素材库页面的筛选、上传和详情状态。 */
import {
  PERMISSION_CODES,
  type AssetKind,
  type DtDataViewEmpty,
  type DtSegmentedOption,
} from '@dt/contracts'
import { computed, onScopeDispose, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'

import type { Asset } from '@/api/assets'
import { useAssetLibrary } from '@/features/assets/useAssetLibrary'
import type { AssetLibrary } from '@/features/assets/useAssetLibrary'
import { useAuthStore } from '@/stores/auth'
import { createAssetsActions } from './assetsActions'
import type { AssetsActions } from './assetsActions'
import { assetEmpty, assetKindOptions } from './assetsView'
import { useAssetFilters, type AssetFilters } from './useAssetFilters'
import { useVariantPolling } from './useVariantPolling'

export interface AssetsPage extends AssetsActions, AssetFilters {
  library: AssetLibrary
  detail: Ref<Asset | null>
  canManage: ComputedRef<boolean>
  canManagePlugins: ComputedRef<boolean>
  kindOptions: ComputedRef<DtSegmentedOption[]>
  kindLabel: ComputedRef<string>
  detailKindLabel: ComputedRef<string>
  empty: ComputedRef<DtDataViewEmpty>
  addFiles: (files: File[]) => Promise<void>
  openDetail: (row: Asset) => void
  closeDetail: () => void
}

/** 装一页素材库。 */
export function useAssetsPage(): AssetsPage {
  const auth = useAuthStore()
  const library = useAssetLibrary({
    insertUploadedRows: false,
    paginationMode: 'page',
  })

  const filters = useAssetFilters(library)
  const { kind } = filters
  const detail = ref<Asset | null>(null)
  const actions = createAssetsActions(library, detail)
  const kindOptions = computed(() => assetKindOptions(library.kinds.value))
  const canManage = computed(() => auth.can([PERMISSION_CODES.assetManage]))
  const canManagePlugins = computed(() =>
    auth.can([PERMISSION_CODES.effectPluginManage]),
  )
  let disposed = false
  onScopeDispose(() => (disposed = true))
  useVariantPolling(detail, library.assets)

  function labelOf(value: AssetKind): string {
    return (
      kindOptions.value.find((option) => option.value === value)?.label ?? value
    )
  }

  async function addFiles(files: File[]): Promise<void> {
    const uploadKind = kind.value
    if (!canManage.value || library.isUploading.value) return
    library.error.value = ''
    const saved = await library.upload(uploadKind, files)
    if (disposed || saved.length === 0) return
    actions.announce(`已上传 ${saved.length} 个素材`)
    // 按当前筛选重取，避免新上传的素材混入搜索结果或改变后续分页边界。
    if (kind.value === uploadKind) await library.reload(kind.value)
  }

  return {
    library,
    ...filters,
    detail,
    canManage,
    canManagePlugins,
    kindOptions,
    kindLabel: computed(() => labelOf(kind.value)),
    detailKindLabel: computed(() => labelOf(detail.value?.kind ?? kind.value)),
    empty: computed(() => assetEmpty(kind.value, library.keyword.value)),
    addFiles,
    openDetail: (row) => {
      actions.detailError.value = ''
      detail.value = row
    },
    closeDetail: () => (detail.value = null),
    ...actions,
  }
}
