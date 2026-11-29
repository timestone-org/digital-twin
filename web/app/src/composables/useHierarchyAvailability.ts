/** @fileoverview 层级图能力探测，服务缺席时只隐藏对应入口。 */
import { computed, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useHierarchyCapabilitiesStore } from '@/stores/hierarchyCapabilities'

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
