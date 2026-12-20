/**
 * @fileoverview 2D 孪生配置变更时的数组绑定键重映射工具。
 */
import { remapComputeBindings, type RemappableBinding } from '@dt/contracts'
import { twin2dBindingRows } from './bindingRows'
import {
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_EDGE_ROW_SLOTS,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_NODE_ROW_SLOTS,
  TWIN_2D_STATUS_BINDING_KEY,
  TWIN_2D_STATUS_ROW_SLOTS,
  arrayRowFieldKey,
} from './constants'
import type { Twin2dBindingRow } from './bindingRows'
import type { Twin2dRowSlot } from './constants'
import type { Twin2dConfig } from './types'

// 各数组绑定槽对应的行内子槽列表
const ROW_SUBS: ReadonlyMap<string, readonly Twin2dRowSlot[]> = new Map<
  string,
  readonly Twin2dRowSlot[]
>([
  [TWIN_2D_NODE_BINDING_KEY, TWIN_2D_NODE_ROW_SLOTS],
  [TWIN_2D_STATUS_BINDING_KEY, TWIN_2D_STATUS_ROW_SLOTS],
  [TWIN_2D_EDGE_BINDING_KEY, TWIN_2D_EDGE_ROW_SLOTS],
])

/**
 * 生成绑定行的稳定匹配键。
 * @param row 绑定行描述
 */
function stableKey(row: Twin2dBindingRow): string {
  return JSON.stringify([row.slotKey, row.entityId, row.entitySlot])
}

/**
 * 建立稳定匹配键到新行号的索引。
 * @param rows 新配置下的全部绑定行
 */
function indexByKey(rows: readonly Twin2dBindingRow[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const row of rows) out.set(stableKey(row), row.index)
  return out
}

/**
 * 构建变更前后仍存在的绑定字段键映射表。
 * @param before 变更前的全部绑定行
 * @param after 变更后的全部绑定行
 */
function movedKeys(
  before: readonly Twin2dBindingRow[],
  after: readonly Twin2dBindingRow[],
): Map<string, string> {
  const indexOf = indexByKey(after)
  const moved = new Map<string, string>()
  for (const [slotKey, subs] of ROW_SUBS) {
    for (const row of before) {
      if (row.slotKey !== slotKey) continue
      const to = indexOf.get(stableKey(row))
      if (to === undefined) continue
      for (const sub of subs) {
        const from = arrayRowFieldKey(slotKey, row.index, sub)
        moved.set(from, arrayRowFieldKey(slotKey, to, sub))
      }
    }
  }
  return moved
}

/**
 * 判断字段键是否属于受管的数组绑定槽。
 * @param fieldKey 绑定字段键
 */
function isArrayRow(fieldKey: string): boolean {
  for (const slotKey of ROW_SUBS.keys()) {
    if (fieldKey.startsWith(`${slotKey}[`)) return true
  }
  return false
}

/**
 * 根据配置变更前后差异重映射数组绑定并丢弃已失效条目。
 * @param prev 变更前的归一化配置
 * @param next 变更后的归一化配置
 * @param bindings 当前全部绑定项
 */
export function remapTwin2dBindings<T extends RemappableBinding>(
  prev: Twin2dConfig,
  next: Twin2dConfig,
  bindings: readonly T[],
): T[] {
  const moved = movedKeys(twin2dBindingRows(prev), twin2dBindingRows(next))
  /**
   * 映射单个字段键，失效数组行返回 null。
   * @param fieldKey 原始字段键
   */
  const mapKey = (fieldKey: string): string | null => {
    const nextKey = moved.get(fieldKey)
    if (nextKey !== undefined) return nextKey
    return isArrayRow(fieldKey) ? null : fieldKey
  }
  const kept: T[] = []
  for (const binding of bindings) {
    const fieldKey = mapKey(binding.fieldKey)
    if (fieldKey === null) continue
    kept.push(
      fieldKey === binding.fieldKey ? binding : { ...binding, fieldKey },
    )
  }
  return remapComputeBindings(kept, mapKey)
}
