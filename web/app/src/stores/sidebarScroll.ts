/** @fileoverview 当前会话中各工作页共享的桌面导航滚动位置。 */
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { useAuthStore } from './auth'

export const useSidebarScrollStore = defineStore('sidebar-scroll', () => {
  const auth = useAuthStore()
  const scrollTop = ref(0)
  watch(
    [() => auth.user?.id, () => auth.isAuthenticated],
    () => {
      scrollTop.value = 0
    },
    { flush: 'sync' },
  )
  return { scrollTop }
})
