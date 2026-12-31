/**
 * @fileoverview 一块可收起面板的开合，跨会话记住用户最后一次的选择。
 */
import { ref, watch, type Ref } from 'vue'

/**
 * 读存过的开合；没存过、存坏了或存储不可用时给缺省。
 * @param key 存储键
 * @param fallback 缺省开合
 */
function readOpen(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : raw === '1'
  } catch {
    return fallback
  }
}

/**
 * 返回并持久化面板开合状态。
 * @param key 存储键
 * @param fallback 缺省开合状态
 */
export function useRememberedOpen(
  key: string,
  fallback: boolean,
): Ref<boolean> {
  const open = ref(readOpen(key, fallback))
  watch(open, (value) => {
    try {
      localStorage.setItem(key, value ? '1' : '0')
      // eslint-disable-next-line no-empty
    } catch {}
  })
  return open
}
