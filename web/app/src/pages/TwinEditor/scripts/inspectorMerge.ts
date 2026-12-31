/** @fileoverview 检查器连续写入的撤销合并键计算。 */
import type { TwinConfig } from '@dt/twin-config'

/**
 * 判断给定值是否为普通对象记录。
 * @param value 待判断的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 判断两份值之间是否存在列表增删或带标识条目重排。
 * @param before 变更前的值
 * @param after 变更后的值
 */
function reshaped(before: unknown, after: unknown): boolean {
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) return true
    return after.some((item, index) => {
      const prev: unknown = before[index]
      if (isRecord(prev) && isRecord(item) && prev['id'] !== item['id'])
        return true
      return reshaped(prev, item)
    })
  }
  if (isRecord(before) && isRecord(after))
    return Object.keys(after).some((key) => reshaped(before[key], after[key]))
  return false
}

/**
 * 返回两份对象间取值不同的排序键名列表；若子列表发生增删或重排则返回空值。
 * @param before 变更前的对象
 * @param after 变更后的对象
 */
function changedKeys(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] | null {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  const changed = [...keys]
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .sort()
  return changed.some((key) => reshaped(before[key], after[key]))
    ? null
    : changed
}

/**
 * 返回实体集合内已修改实体及其变更键的标识列表；若发生增删或重排则返回空值。
 * @param section 实体集合名称
 * @param before 变更前的集合
 * @param after 变更后的集合
 */
function listChanges(
  section: string,
  before: readonly unknown[],
  after: readonly unknown[],
): string[] | null {
  if (before.length !== after.length) return null
  const parts: string[] = []
  for (const [index, item] of after.entries()) {
    const prev = before[index]
    if (prev === item) continue
    if (!isRecord(prev) || !isRecord(item) || prev['id'] !== item['id'])
      return null
    const id = typeof item['id'] === 'string' ? item['id'] : String(index)
    const keys = changedKeys(prev, item)
    if (keys === null) return null
    parts.push(`${section}:${id}:${keys.join(',')}`)
  }
  return parts
}

/**
 * 计算检查器单次写入对应的合并键；发生增删、重排或无实质变更时返回空值。
 * @param before 写入前的配置
 * @param patch 本次写入的配置片段
 */
export function inspectorMergeKey(
  before: TwinConfig,
  patch: Partial<TwinConfig>,
): string | null {
  const parts: string[] = []
  for (const [section, next] of Object.entries(patch)) {
    const prev: unknown = Reflect.get(before, section)
    if (prev === next) continue
    if (Array.isArray(prev) && Array.isArray(next)) {
      const changes = listChanges(section, prev, next)
      if (changes === null) return null
      parts.push(...changes)
    } else if (isRecord(prev) && isRecord(next)) {
      const keys = changedKeys(prev, next)
      if (keys === null) return null
      parts.push(`${section}:${keys.join(',')}`)
    } else {
      parts.push(section)
    }
  }
  return parts.length === 0 ? null : `inspect|${parts.sort().join('|')}`
}
