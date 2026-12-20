/** @fileoverview 素材名称回显：引用保持持久化身份，异步名称仅用于展示。 */
import { parseAssetRef } from '@dt/contracts'
import { computed, onUnmounted, ref, watch } from 'vue'
import type { ComputedRef } from 'vue'

import { getAsset } from '@/api/assets'
import { useRacedFetch } from '@/composables/useRacedFetch'

/**
 * 按当前引用异步解析并返回用于展示的素材名称。
 * @param current 返回当前素材引用的函数
 */
export function useAssetName(current: () => string): ComputedRef<string> {
  const label = ref('')
  const raced = useRacedFetch()
  watch(
    current,
    (value) => {
      raced.cancel()
      const id = parseAssetRef(value)
      label.value = id === null ? '未选择模型' : '正在读取模型名称…'
      if (id === null) return
      void raced.run(() => getAsset(id), {
        ok: (asset) => {
          label.value = asset.name
        },
        fail: () => {
          label.value = '模型名称暂不可用'
        },
        settled: () => undefined,
      })
    },
    { immediate: true },
  )
  onUnmounted(raced.cancel)
  return computed(() => label.value)
}
