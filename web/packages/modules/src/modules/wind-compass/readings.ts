/** @fileoverview 风向角归一化、八方位标签转换与风象读数状态格式化。 */
import type { ModuleSlotMeta } from '@dt/contracts'

import { fmtNumber } from '../../shared/format'
import { cellState, reasonOf } from '../../shared/slotState'

const DIRECTIONS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'] // 八方位名称列表

/**
 * 将风向角度归一化到 0 至 360 度范围，无效值返回空。
 * @param raw 原始风向角数值
 */
export function normalizeDirection(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  return ((raw % 360) + 360) % 360
}

/**
 * 根据风向角度返回最接近的八方位名称。
 * @param angle 归一化后的风向角度
 */
export function directionLabel(angle: number | null): string {
  return angle === null ? '—' : (DIRECTIONS[Math.round(angle / 45) % 8] ?? '—')
}

/**
 * 汇总单个风象槽位的状态、显示文案、原因说明与数值。
 * @param raw 槽位原始值
 * @param slot 槽位元信息
 * @param hasSlots 是否存在逐槽元信息
 * @param precision 小数位数
 */
export function windReading(
  raw: unknown,
  slot: ModuleSlotMeta | undefined,
  hasSlots: boolean,
  precision: number,
) {
  const state = cellState(slot, raw, hasSlots)
  const value =
    state === 'ok' && typeof raw === 'number' && Number.isFinite(raw)
      ? raw
      : null
  const text =
    state === 'pending'
      ? '等待数据'
      : state === 'error'
        ? '读取失败'
        : fmtNumber(value, precision)
  return {
    value,
    text,
    reason: reasonOf(state, slot),
    isStale: slot?.isStale === true,
  }
}
