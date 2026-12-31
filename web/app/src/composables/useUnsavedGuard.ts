/** @fileoverview 在存在未保存改动时拦截关闭标签页或刷新页面操作。 */
import { onBeforeUnmount, watch } from 'vue'
import { useWorkspaceDirty } from '@/features/workspace/useWorkspaceGuard'

/**
 * 注册未保存改动时的离开页面拦截。
 * @param isDirty 返回当前是否存在未保存改动的取值函数
 */
export function useUnsavedGuard(isDirty: () => boolean): void {
  useWorkspaceDirty(isDirty)
  /**
   * 触发浏览器离开页面确认提示。
   * @param event 卸载前事件
   */
  function block(event: BeforeUnloadEvent): void {
    event.preventDefault()
    event.returnValue = ''
  }

  watch(
    isDirty,
    (isBlocked) => {
      if (isBlocked) window.addEventListener('beforeunload', block)
      else window.removeEventListener('beforeunload', block)
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', block)
  })
}
