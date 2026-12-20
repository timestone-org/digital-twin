/** @fileoverview 管理并持久化侧栏的展开与折叠状态。 */

import { ref, watch, type Ref } from 'vue'

const STORAGE_KEY = 'dt.sidebar.collapsed' // 侧栏折叠状态的存储键

/**
 * 读取已保存的侧栏折叠状态。
 * @param fallback 未记录时的默认状态
 */
function read(fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw === null ? fallback : raw === '1'
  } catch {
    return fallback
  }
}

/** 侧栏折叠状态与切换操作接口。 */
export interface SidebarHandle {
  isCollapsed: Ref<boolean>
  toggle: () => void
}

/**
 * 管理侧栏折叠状态并持久化变更。
 * @param fallback 未记录时的默认状态
 */
export function useSidebar(fallback = false): SidebarHandle {
  const isCollapsed = ref(read(fallback))

  watch(isCollapsed, (next) => {
    try {
      localStorage.setItem(STORAGE_KEY, next ? '1' : '0')
      // eslint-disable-next-line no-empty
    } catch {}
  })

  /** 切换侧栏展开与折叠状态。 */
  function toggle(): void {
    isCollapsed.value = !isCollapsed.value
  }

  return { isCollapsed, toggle }
}
