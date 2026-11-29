/** @fileoverview 匿名对象行的本地身份，配合不可变编辑与调序。 */
import { shallowRef, toRaw, watch } from 'vue'

interface KeyedRow<T> {
  item: T
  key: symbol
}

/**
 * 以原始对象为行身份，替换时显式继承键。标识仅存于组件。
 * @param source 当前列表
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
        // 同一行的旧值和新值同时出现时，各自占用一个键。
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

  function removeKey(order: number): void {
    const row = rows.value[order]
    if (row === undefined) return
    const group = keys.get(toRaw(row.item))
    // 同一个对象被多个条目引用时，明确移除所选条目的键。
    if (group !== undefined && group.length > 1) {
      keys.set(
        toRaw(row.item),
        group.filter((key) => key !== row.key),
      )
    }
  }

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
