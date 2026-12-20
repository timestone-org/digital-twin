/** @fileoverview 层级图能力探测与导航使用的最近一次结果。 */
import { defineStore } from 'pinia'
import { onScopeDispose, readonly, ref, watch } from 'vue'
import type { HierarchyCapabilities } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { capabilities } from '@/api/hierarchy'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from './auth'

export const useHierarchyCapabilitiesStore = defineStore(
  'hierarchy-capabilities',
  () => {
    const auth = useAuthStore(),
      request = useRacedFetch()
    const isAvailable = ref(false)
    let pending: Promise<HierarchyCapabilities> | null = null
    /** 生成当前用户及权限对应的能力缓存标识。 */
    const identity = () =>
      `${auth.user?.id ?? ''}:${auth.can([PERMISSION_CODES.hierarchyView])}`
    watch(
      identity,
      () => {
        isAvailable.value = false
        pending = null
        request.cancel()
      },
      { flush: 'sync' },
    )
    onScopeDispose(request.cancel)
    /** 拉取层级图能力配置并更新可用状态。 */
    async function fetchCapability(): Promise<HierarchyCapabilities> {
      let value: HierarchyCapabilities | null = null
      let failure: unknown = new Error('能力探测已取消，请重新检查')
      await request.run((signal) => capabilities(signal), {
        ok: (result) => {
          value = result
          isAvailable.value = result.is_enabled
        },
        fail: (error) => {
          failure = error
          isAvailable.value = false
        },
        settled: () => undefined,
      })
      if (value === null) throw failure
      return value
    }
    /** 加载层级图能力配置，并发调用复用进行中的请求。 */
    function load(): Promise<HierarchyCapabilities> {
      if (pending) return pending
      const current = fetchCapability().finally(() => {
        if (pending === current) pending = null
      })
      pending = current
      return current
    }
    return { load, isAvailable: readonly(isAvailable) }
  },
)
