/** @fileoverview 层级图能力可用性状态，用于控制相关入口展示。 */
import { computed, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useHierarchyCapabilitiesStore } from '@/stores/hierarchyCapabilities'

/**
 * 结合权限条件与能力探测结果计算层级图是否可用。
 * @param allowed 当前上下文是否允许展示层级图入口
 */
export function useHierarchyAvailability(allowed: () => boolean) {
  const auth = useAuthStore()
  const capabilities = useHierarchyCapabilitiesStore()
  watch(
    [allowed, () => auth.user?.id],
    ([isAllowed]) => {
      if (isAllowed) void capabilities.load().catch(() => undefined)
    },
    { immediate: true },
  )
  return computed(() => allowed() && capabilities.isAvailable)
}
