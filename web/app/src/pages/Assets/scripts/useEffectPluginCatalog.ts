/**
 * @fileoverview 素材库「特效插件」页签的状态管理：筛选、分页加载、刷新与详情打开。
 */
import type {
  EffectPlugin,
  EffectPluginCategory,
  EffectPluginRuntime,
  EffectPluginSource,
} from '@dt/contracts'
import { onUnmounted, ref, type Ref } from 'vue'

import { listEffectPlugins, type EffectPluginQuery } from '@/api/effectPlugins'

export interface EffectPluginCatalogState {
  items: Ref<EffectPlugin[]>
  total: Ref<number>
  esmEnabled: Ref<boolean>
  loading: Ref<boolean>
  error: Ref<string>
  keyword: Ref<string>
  category: Ref<EffectPluginCategory | ''>
  runtime: Ref<EffectPluginRuntime | ''>
  source: Ref<EffectPluginSource | ''>
  reload: () => Promise<void>
  clearFilters: () => void
}

interface CatalogRefs {
  items: Ref<EffectPlugin[]>
  total: Ref<number>
  esmEnabled: Ref<boolean>
  loading: Ref<boolean>
  error: Ref<string>
  keyword: Ref<string>
  category: Ref<EffectPluginCategory | ''>
  runtime: Ref<EffectPluginRuntime | ''>
  source: Ref<EffectPluginSource | ''>
}

function buildQuery(refs: CatalogRefs): EffectPluginQuery {
  return {
    q: refs.keyword.value || undefined,
    category: refs.category.value || undefined,
    runtime: refs.runtime.value || undefined,
    source: refs.source.value || undefined,
    page: 1,
    size: 100,
  }
}

function createCatalogLoader(refs: CatalogRefs): {
  reload: () => Promise<void>
  cancel: () => void
} {
  let abort: AbortController | null = null
  const cancel = (): void => {
    abort?.abort()
    abort = null
  }
  const reload = async (): Promise<void> => {
    cancel()
    const controller = new AbortController()
    abort = controller
    refs.loading.value = true
    refs.error.value = ''
    try {
      const res = await listEffectPlugins(buildQuery(refs), controller.signal)
      if (controller.signal.aborted) return
      refs.items.value = [...res.items]
      refs.total.value = res.total
      refs.esmEnabled.value = res.esmEnabled
    } catch (caught) {
      if (!controller.signal.aborted) {
        refs.error.value =
          caught instanceof Error ? caught.message : '加载特效插件列表失败'
      }
    } finally {
      if (abort === controller) {
        abort = null
        refs.loading.value = false
      }
    }
  }
  return { reload, cancel }
}

/** 托管特效插件目录的检索与防竞态加载。 */
export function useEffectPluginCatalog(): EffectPluginCatalogState {
  const refs: CatalogRefs = {
    items: ref<EffectPlugin[]>([]),
    total: ref(0),
    esmEnabled: ref(true),
    loading: ref(false),
    error: ref(''),
    keyword: ref(''),
    category: ref<EffectPluginCategory | ''>(''),
    runtime: ref<EffectPluginRuntime | ''>(''),
    source: ref<EffectPluginSource | ''>(''),
  }
  const { reload, cancel } = createCatalogLoader(refs)
  const clearFilters = (): void => {
    refs.keyword.value = ''
    refs.category.value = ''
    refs.runtime.value = ''
    refs.source.value = ''
    void reload()
  }
  onUnmounted(cancel)
  return { ...refs, reload, clearFilters }
}
