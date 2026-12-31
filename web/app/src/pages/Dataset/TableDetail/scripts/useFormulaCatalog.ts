/** @fileoverview 加载台账公式编辑器所需的函数目录、可引用列与跨表引用信息。 */

import { onScopeDispose, ref, type Ref } from 'vue'
import type { DatasetFormulaCatalog } from '@dt/contracts'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

/** 公式函数目录加载状态与操作。 */
export interface FormulaCatalogState {
  catalog: Ref<DatasetFormulaCatalog | null>
  loading: Ref<boolean>
  /** 目录加载失败时的提示文案。 */
  failure: Ref<string>
  load: () => Promise<void>
}

/**
 * 创建指定台账的公式函数目录加载器。
 * @param tableId 获取目标台账 ID 的函数
 */
export function useFormulaCatalog(tableId: () => string): FormulaCatalogState {
  const catalog = ref<DatasetFormulaCatalog | null>(null)
  const loading = ref(false)
  const failure = ref('')
  const raced = useRacedFetch()

  /** 加载当前台账的公式函数目录。 */
  async function load(): Promise<void> {
    loading.value = true
    failure.value = ''
    await raced.run(
      (signal) => dataset.getDatasetFormulaCatalog(tableId(), signal),
      {
        ok: (result) => {
          catalog.value = result
          failure.value = ''
        },
        fail: (caught) => {
          catalog.value = null
          failure.value = describeError(caught)
        },
        settled: () => (loading.value = false),
      },
    )
  }

  onScopeDispose(() => raced.cancel())

  return { catalog, loading, failure, load }
}
