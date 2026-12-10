/** @fileoverview 从 Vue Router 的浏览器历史读取当前页的站内来路。 */
import { computed } from 'vue'
import type { Router } from 'vue-router'

/** 随路由更新读取上一条历史，直达页面时返回 null。 */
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
