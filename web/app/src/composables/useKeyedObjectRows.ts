/** @fileoverview 为无稳定标识的对象列表行维护组件内本地身份键。 */
import { shallowRef, toRaw, watch } from 'vue'

/** 携带本地身份键的列表行项。 */
interface KeyedRow<T> {
  item: T
  key: symbol
}

/**
 * 为对象列表维护稳定的本地行身份键并支持替换与移除。
 * @param source 当前对象列表读取函数
 */
export function useKeyedObjectRows<T extends object>(
  source: () => readonly T[],
) {
  const keys = new WeakMap<T, symbol[]>()
  const rows = shallowRef<KeyedRow<T>[]>([])

  watch(
    () => [...source()],
    (items) => {
      const occurrences = new Map<T, number>()
      const activeKeys = new Set<symbol>()
      rows.value = items.map((item) => {
        const raw = toRaw(item)
        const occurrence = occurrences.get(raw) ?? 0
        occurrences.set(raw, occurrence + 1)
        const group = keys.get(raw) ?? []
        const previous = group[occurrence]
        const key =
          previous === undefined || activeKeys.has(previous)
            ? Symbol()
            : previous
        activeKeys.add(key)
        group[occurrence] = key
        keys.set(raw, group)
        return { item, key }
      })
    },
    { immediate: true },
  )

  /**
   * 移除指定位置行对应的本地身份键记录。
   * @param order 目标行下标
   */
  function removeKey(order: number): void {
    const row = rows.value[order]
    if (row === undefined) return
    const group = keys.get(toRaw(row.item))
    if (group !== undefined && group.length > 1) {
      keys.set(
        toRaw(row.item),
        group.filter((key) => key !== row.key),
      )
    }
  }

  /**
   * 将指定位置行的身份键迁移到替换对象上。
   * @param order 目标行下标
   * @param replacement 替换后的对象
   */
  function keepKey(order: number, replacement: T): T {
    const row = rows.value[order]
    if (row !== undefined && toRaw(row.item) !== toRaw(replacement)) {
      removeKey(order)
      keys.set(toRaw(replacement), [row.key])
    }
    return replacement
  }

  return { rows, keepKey, removeKey }
}
