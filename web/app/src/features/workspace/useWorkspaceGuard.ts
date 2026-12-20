/** @fileoverview 协调缓存页签的脏状态上报与离开确认。 */
import { onBeforeUnmount, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import type { RouteLocationNormalized } from 'vue-router'
import { useWorkspace, useWorkspacePage } from './context'

/**
 * 将当前页面的未保存状态同步到所属页签。
 * @param isDirty 返回是否存在未保存改动的函数
 */
export function useWorkspaceDirty(isDirty: () => boolean): void {
  const workspace = useWorkspace()
  const page = useWorkspacePage()
  if (workspace === null || page === null) return
  watch(isDirty, (dirty) => workspace.update(page.key, { dirty }), {
    immediate: true,
    flush: 'sync',
  })
}

/**
 * 注册页签关闭确认并控制路由离开或更新时的拦截逻辑。
 * @param guard 判断是否允许离开或关闭的守卫回调
 * @param changed 判断路由更新是否需要触发确认的比较函数
 */
export function useWorkspaceGuard(
  guard: () => boolean | Promise<boolean>,
  changed: (
    to: RouteLocationNormalized,
    from: RouteLocationNormalized,
  ) => boolean = () => true,
): void {
  const workspace = useWorkspace()
  const page = useWorkspacePage()
  if (workspace !== null && page !== null) {
    onBeforeUnmount(workspace.registerGuard(page.key, guard))
  }
  /**
   * 判断当前路由导航是否允许离开。
   * @param to 目标路由对象
   */
  function leave(to: RouteLocationNormalized): boolean | Promise<boolean> {
    if (page !== null && workspace?.isClosing(page.key) === true) return true
    if (page?.cached === true && workspace?.canRetain(to) === true) return true
    return guard()
  }
  onBeforeRouteLeave(leave)
  onBeforeRouteUpdate((to, from) => (changed(to, from) ? leave(to) : true))
}
