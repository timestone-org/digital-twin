/** @fileoverview 读取当前路由对应的上一条站内页面路径。 */
import { computed } from 'vue'
import type { Router } from 'vue-router'

/**
 * 返回当前路由的上一条有效站内路径；直达页面时为空。
 * @param router 路由实例
 */
export function usePreviousPage(router: Router) {
  return computed(() => {
    const current = router?.currentRoute?.value.fullPath
    const previous = router?.options?.history.state.back
    return typeof previous === 'string' &&
      previous.startsWith('/') &&
      !previous.startsWith('//') &&
      !previous.startsWith('/\\') &&
      previous !== current
      ? previous
      : null
  })
}
