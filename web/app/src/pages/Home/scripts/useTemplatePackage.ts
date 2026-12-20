/** @fileoverview 当前选中模板的详情读取与联动确认数据。 */
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { DashboardTemplateDetail } from '@dt/contracts'
import { getDashboardTemplate } from '@/api/dashboardTemplates'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

/**
 * 加载当前选中模板的完整配置内容。
 * @param selectedId 当前模板标识的读取函数
 */
export function useTemplatePackage(selectedId: () => string) {
  const detail = shallowRef<DashboardTemplateDetail | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const request = useRacedFetch()
  onScopeDispose(request.cancel)
  const payload = computed(() =>
    detail.value?.id === selectedId() ? detail.value.payload : null,
  )
  /** 重新加载当前选中模板的完整配置。 */
  async function load(): Promise<void> {
    const id = selectedId()
    detail.value = null
    error.value = null
    loading.value = id !== ''
    if (!loading.value) {
      request.cancel()
      return
    }
    await request.run((signal) => getDashboardTemplate(id, signal), {
      ok: (result) => {
        detail.value = result
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        loading.value = false
      },
    })
  }
  watch(
    selectedId,
    () => {
      void load()
    },
    { immediate: true, flush: 'post' },
  )
  return { payload, loading, error, load }
}
