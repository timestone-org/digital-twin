/** @fileoverview 管理并按页持久化列表页的表格或卡片视图模式。 */

import { ref, watch, type Ref } from 'vue'
import type { DtDataViewMode } from '@dt/contracts'

const PREFIX = 'dt.view-mode.' // 视图模式存储键前缀

/**
 * 读取指定页面已保存的视图模式。
 * @param key 页面标识
 * @param fallback 未记录时的默认视图模式
 */
function read(key: string, fallback: DtDataViewMode): DtDataViewMode {
  try {
    const raw = localStorage.getItem(`${PREFIX}${key}`)
    return raw === 'table' || raw === 'card' ? raw : fallback
  } catch {
    return fallback
  }
}

/**
 * 管理指定页面的视图模式并持久化变更。
 * @param key 页面标识
 * @param fallback 未记录时的默认视图模式
 */
export function useViewMode(
  key: string,
  fallback: DtDataViewMode = 'table',
): Ref<DtDataViewMode> {
  const mode = ref<DtDataViewMode>(read(key, fallback))
  watch(mode, (next) => {
    try {
      localStorage.setItem(`${PREFIX}${key}`, next)
      // eslint-disable-next-line no-empty
    } catch {}
  })
  return mode
}
