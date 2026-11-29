/** @fileoverview 给没有独立 id 的只读列表分配渲染标识。 */

/**
 * 以内容标识为主键，仅在标识相同的条目之间分配副号。
 * @param items 待渲染的条目，保留原顺序
 * @param identify 条目携带的标识
 */
export function keyedList<T>(
  items: readonly T[],
  identify: (item: T) => string,
): { item: T; key: string }[] {
  const occurrences = new Map<string, number>()
  return items.map((item) => {
    const identity = identify(item)
    const occurrence = occurrences.get(identity) ?? 0
    occurrences.set(identity, occurrence + 1)
    return { item, key: `${identity}:${String(occurrence)}` }
  })
}
