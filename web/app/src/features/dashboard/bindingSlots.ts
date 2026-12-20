/** @fileoverview 绑定槽行与分组的纯转换逻辑，支持普通槽展开、数组槽行维护与点位写入。 */
import {
  remapComputeBindings,
  type BindingPayload,
  type BindingSpec,
} from '@dt/contracts'

/** 面板上的一个可绑位置。 */
export interface BindingSlotRow {
  /** 落库使用的字段键。 */
  fieldKey: string
  /** 该位置的槽位声明。 */
  spec: BindingSpec
  /** 数组槽的行号，普通槽为空。 */
  rowIndex?: number
}

/**
 * 拼装数组槽指定行与子槽的字段键。
 * @param slotKey 数组槽键
 * @param index 行号
 * @param sub 子槽键
 */
export function rowFieldKey(
  slotKey: string,
  index: number,
  sub: string,
): string {
  return `${slotKey}[${index}].${sub}`
}

/**
 * 将实体级行表按槽声明展开为逐子槽行列表，单子槽或无声明时原样保留。
 * @param rows 原始行表
 * @param specs 槽声明列表
 */
export function expandSubSlotRows<
  T extends { slotKey: string; index: number; fieldKey: string },
>(rows: readonly T[], specs: readonly BindingSpec[]): T[] {
  const subsBySlot = new Map(
    specs
      .filter(
        (spec) => spec.isArray === true && (spec.arrayFields?.length ?? 0) > 1,
      )
      .map((spec) => [spec.key, spec.arrayFields ?? []]),
  )
  if (subsBySlot.size === 0) return [...rows]
  return rows.flatMap((row) => {
    const subs = subsBySlot.get(row.slotKey)
    if (subs === undefined) return [row]
    return subs.map((sub) => ({
      ...row,
      fieldKey: rowFieldKey(row.slotKey, row.index, sub.key),
    }))
  })
}

/**
 * 计算指定数组槽当前已占用的行数。
 * @param bindings 该节点全部绑定
 * @param slotKey 数组槽键
 */
export function arrayRowCount(
  bindings: readonly BindingPayload[],
  slotKey: string,
): number {
  const prefix = `${slotKey}[`
  let top = -1
  for (const binding of bindings) {
    if (!binding.fieldKey.startsWith(prefix)) continue
    const closing = binding.fieldKey.indexOf(']', prefix.length)
    if (closing < 0) continue
    const index = Number(binding.fieldKey.slice(prefix.length, closing))
    if (Number.isInteger(index) && index > top) top = index
  }
  return top + 1
}

/**
 * 一个槽声明摊成面板上的若干行。
 * @param spec 槽声明
 * @param rowCount 数组槽的行数，普通槽忽略
 */
export function slotRows(
  spec: BindingSpec,
  rowCount: number,
): BindingSlotRow[] {
  if (spec.isArray !== true) return [{ fieldKey: spec.key, spec }]
  const subs = spec.arrayFields ?? []
  const rows: BindingSlotRow[] = []
  for (let index = 0; index < rowCount; index += 1) {
    for (const sub of subs) {
      rows.push({
        fieldKey: rowFieldKey(spec.key, index, sub.key),
        spec: sub,
        rowIndex: index,
      })
    }
  }
  return rows
}

/**
 * 删除数组槽指定行并将后续行号连续前移。
 * @param bindings 该节点全部绑定
 * @param slotKey 数组槽键
 * @param index 要删的行号
 */
export function withRowRemoved(
  bindings: readonly BindingPayload[],
  slotKey: string,
  index: number,
): BindingPayload[] {
  const prefix = `${slotKey}[`
  /**
   * 映射删除行后的新字段键，待删除行返回 null。
   * @param fieldKey 原始字段键
   */
  const mapKey = (fieldKey: string): string | null => {
    if (!fieldKey.startsWith(prefix)) return fieldKey
    const closing = fieldKey.indexOf(']', prefix.length)
    if (closing < 0) return fieldKey
    const at = Number(fieldKey.slice(prefix.length, closing))
    if (at === index) return null
    if (at < index) return fieldKey
    return `${prefix}${at - 1}${fieldKey.slice(closing)}`
  }
  const kept: BindingPayload[] = []
  for (const binding of bindings) {
    const nextKey = mapKey(binding.fieldKey)
    if (nextKey === null) continue
    kept.push(
      nextKey === binding.fieldKey
        ? binding
        : { ...binding, fieldKey: nextKey },
    )
  }
  return remapComputeBindings(kept, mapKey)
}

/**
 * 将选中的点位写入绑定记录，历史来源同时保留已有分桶口径。
 * @param current 当前绑定
 * @param pointKey 点位标识
 */
export function withPickedPoint(
  current: BindingPayload,
  pointKey: string,
): BindingPayload {
  if (current.sourceKind !== 'archive') {
    return { ...current, nodeKey: pointKey }
  }
  const detail = current.detailJson
  const archive = detail !== null && 'nodeKey' in detail ? detail : null
  return {
    ...current,
    detailJson: {
      nodeKey: pointKey,
      range: current.detailJson?.range ?? { lastWindow: '1h' },
      ...(archive?.interval !== undefined
        ? { interval: archive.interval }
        : {}),
      ...(archive?.aggregate !== undefined
        ? { aggregate: archive.aggregate }
        : {}),
      ...(archive?.timezone !== undefined
        ? { timezone: archive.timezone }
        : {}),
    },
  }
}

/** 面板上的一组：普通槽只有一组，数组槽每行一组。 */
export interface BindingSlotGroup {
  /** 组标题；普通槽没有。 */
  title: string | null
  /** 数组槽的行号；普通槽没有。 */
  rowIndex: number | null
  rows: readonly BindingSlotRow[]
}

/**
 * 一个槽声明摊成面板上的若干组。
 * @param spec 槽声明
 * @param rowCount 数组槽的行数
 */
export function slotGroups(
  spec: BindingSpec,
  rowCount: number,
): BindingSlotGroup[] {
  if (spec.isArray !== true) {
    return [{ title: null, rowIndex: null, rows: slotRows(spec, 0) }]
  }
  const groups: BindingSlotGroup[] = []
  for (let index = 0; index < rowCount; index += 1) {
    groups.push({
      title: `第 ${index + 1} 行`,
      rowIndex: index,
      rows: (spec.arrayFields ?? []).map((sub) => ({
        fieldKey: rowFieldKey(spec.key, index, sub.key),
        spec: sub,
        rowIndex: index,
      })),
    })
  }
  return groups
}
