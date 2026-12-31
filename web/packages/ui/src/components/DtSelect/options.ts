/** @fileoverview 下拉选项过滤与可用项索引查找逻辑。 */

import type { DtSelectOption } from '@dt/contracts'

export const SEARCHABLE_THRESHOLD = 8 // 默认启用搜索的最小选项数。

/**
 * 按关键词过滤选项。
 * @param options 全量选项
 * @param query 关键词，空串表示不过滤
 */
export function filterOptions(
  options: readonly DtSelectOption[],
  query: string,
): DtSelectOption[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return [...options]
  return options.filter(
    (option) =>
      option.label.toLowerCase().includes(needle) ||
      option.value.toLowerCase().includes(needle),
  )
}

/**
 * 查找第一个可用选项的下标。
 * @param options 选项列表
 */
export function firstEnabled(options: readonly DtSelectOption[]): number {
  return options.findIndex((option) => option.disabled !== true)
}

/**
 * 查找最后一个可用选项的下标。
 * @param options 选项列表
 */
export function lastEnabled(options: readonly DtSelectOption[]): number {
  for (let index = options.length - 1; index >= 0; index -= 1) {
    if (options[index]?.disabled !== true) return index
  }
  return -1
}

/**
 * 从当前位置循环查找下一个可用选项的下标。
 * @param options 当前可见的选项
 * @param from 当前高亮下标
 * @param delta 移动方向与步长
 */
export function nextEnabled(
  options: readonly DtSelectOption[],
  from: number,
  delta: number,
): number {
  const total = options.length
  if (total === 0) return -1
  let cursor = from
  for (let step = 0; step < total; step += 1) {
    cursor = (cursor + delta + total) % total
    if (options[cursor]?.disabled !== true) return cursor
  }
  return -1
}

/**
 * 查找指定值在选项列表中的下标。
 * @param options 选项列表
 * @param value 目标选项值
 */
export function indexOfValue(
  options: readonly DtSelectOption[],
  value: string,
): number {
  return options.findIndex((option) => option.value === value)
}
