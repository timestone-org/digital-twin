/** @fileoverview 装配工作页签会话并与账号、路由及权限生命周期联动。 */
import { computed, onBeforeUnmount, watch } from 'vue'
import { isAllowed } from '@dt/security'
import { useConfirm, useToast } from '@dt/ui'
import type { Router } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useEmbedContext } from '@/features/embed/context'
import type { Workspace } from './context'
import { WorkspaceTabs } from './workspaceTabs'

/**
 * 创建并维护绑定到当前账号与路由生命周期的工作页签会话。
 * @param router 应用路由实例
 */
export function useWorkspaceTabs(router: Router): Workspace {
  const auth = useAuthStore()
  const embed = useEmbedContext()
  const toast = useToast()
  const confirm = useConfirm()
  const enabled = computed(
    () => auth.isAuthenticated && !embed.isEmbedded.value,
  )
  const workspace = new WorkspaceTabs(router, {
    enabled,
    canAccess: (route) =>
      isAllowed(
        auth.permissions,
        route.meta.permissions ?? [],
        route.meta.permissionMode,
      ),
    reportError: (message) => toast.error(message),
  })
  watch(
    [enabled, () => auth.user?.id],
    () => {
      if (workspace.closing.value) confirm.resolve(false)
      workspace.reset()
    },
    { flush: 'sync' },
  )
  watch(
    () => auth.permissions,
    () => workspace.prune(),
  )
  watch(
    [router.currentRoute, enabled, () => auth.user?.id],
    () => workspace.visit(),
    { immediate: true, flush: 'sync' },
  )
  onBeforeUnmount(() => workspace.reset())
  return workspace
}
