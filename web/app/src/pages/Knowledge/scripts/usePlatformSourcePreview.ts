/** @fileoverview 平台来源试读的反馈与过期请求清理。 */
import { onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { ComputedRef } from 'vue'
import type { PlatformSourcePreview } from '@dt/contracts'
import { previewPlatformSource } from '@/api/knowledge'
import type { PlatformSourceConfig } from '@/api/knowledge'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { messageOf } from './knowledgeState'

export function usePlatformSourcePreview(
  baseId: () => string,
  config: ComputedRef<PlatformSourceConfig>,
) {
  const race = useRacedFetch()
  const isReading = ref(false)
  const result = shallowRef<PlatformSourcePreview | null>(null)
  const error = ref('')

  function clear(): void {
    race.cancel()
    result.value = null
    error.value = ''
    isReading.value = false
  }

  watch([baseId, config], clear)
  onScopeDispose(race.cancel)

  async function read(): Promise<void> {
    if (isReading.value) return
    isReading.value = true
    result.value = null
    error.value = ''
    const id = baseId()
    const draft = config.value
    await race.run((signal) => previewPlatformSource(id, draft, signal), {
      ok: (preview) => {
        result.value = preview
      },
      fail: (cause) => {
        error.value = messageOf(cause)
      },
      settled: () => {
        isReading.value = false
      },
    })
  }

  return { read, result, error, isReading }
}
