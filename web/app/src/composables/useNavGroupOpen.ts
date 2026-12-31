/** @fileoverview 侧栏导航分组展开状态管理，跨页面与会话保留各分组开合状态。 */

import { ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'

const STORAGE_KEY = 'dt.nav.openGroups' // 侧栏分组展开状态的存储键

/** 读取已记录展开的分组键集合。 */
function readOpenKeys(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw === null ? [] : JSON.parse(raw)
    const list: unknown[] = Array.isArray(parsed) ? parsed : []
    return new Set(list.filter((key): key is string => typeof key === 'string'))
  } catch {
    return new Set()
  }
}

/**
 * 持久化指定分组的展开状态。
 * @param key 分组标识
 * @param open 是否展开
 */
function persist(key: string, open: boolean): void {
  const keys = readOpenKeys()
  if (open) keys.add(key)
  else keys.delete(key)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...keys]))
    // eslint-disable-next-line no-empty
  } catch {}
}

/**
 * 管理单个侧栏分组的开合状态并自动持久化。
 * @param key 分组标识
 * @param fallback 未记录时的默认展开状态
 */
export function useNavGroupOpen(
  key: MaybeRefOrGetter<string>,
  fallback: boolean,
): Ref<boolean> {
  const isOpen = ref(readOpenKeys().has(toValue(key)) || fallback)
  watch(isOpen, (next) => persist(toValue(key), next), { immediate: true })
  return isOpen
}
