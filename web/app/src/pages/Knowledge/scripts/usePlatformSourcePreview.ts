/** @fileoverview 管理平台来源配置试读的请求状态与结果清理。 */
import { onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { ComputedRef } from 'vue'
import type { PlatformSourcePreview } from '@dt/contracts'
import { previewPlatformSource } from '@/api/knowledge'
import type { PlatformSourceConfig } from '@/api/knowledge'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { messageOf } from './knowledgeState'

/**
 * 提供平台来源配置的试读请求及结果状态，参数变化时自动清空旧反馈。
 * @param baseId 获取当前知识库标识的函数
 * @param config 当前平台来源配置计算属性
 */
export function usePlatformSourcePreview(
  baseId: () => string,
  config: ComputedRef<PlatformSourceConfig>,
) {
  const race = useRacedFetch()
  const isReading = ref(false)
  const result = shallowRef<PlatformSourcePreview | null>(null)
  const error = ref('')

  /** 取消进行中的试读请求并清空结果与错误。 */
  function clear(): void {
    race.cancel()
    result.value = null
    error.value = ''
    isReading.value = false
  }

  watch([baseId, config], clear)
  onScopeDispose(race.cancel)

  /** 按当前配置发起一次平台来源试读请求。 */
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
