/** @fileoverview 数据格状态档位判定与无值提示文案生成工具。 */
import type { ModuleSlotMeta } from '@dt/contracts'

export const CELL_STATES = ['ok', 'pending', 'error', 'unbound'] as const // 数据格状态档位列表
/** 数据格状态档位类型。 */
export type CellState = (typeof CELL_STATES)[number]

// 各非正常状态档位的默认提示文案
export const REASONS: Record<Exclude<CellState, 'ok'>, string> = {
  unbound: '当前数据格未绑定数据来源',
  pending: '已绑定，正在等待首个读数',
  error: '读取失败',
}

/**
 * 判定指定数据格当前所处的状态档位。
 * @param slot 该槽位的取数元数据
 * @param raw 该格的原始值
 * @param hasSlots 运行时是否下发了逐槽状态元数据
 */
export function cellState(
  slot: ModuleSlotMeta | undefined,
  raw: unknown,
  hasSlots: boolean,
): CellState {
  if (slot !== undefined) return slot.state
  if (!hasSlots) return raw === undefined ? 'unbound' : 'ok'
  return 'unbound'
}

/**
 * 生成无值状态的提示文案，错误状态会附带详情。
 * @param state 当前数据格状态档位
 * @param slot 该槽位的取数元数据
 * @param reasons 各状态档位的提示文案映射
 */
export function reasonOf(
  state: CellState,
  slot: ModuleSlotMeta | undefined,
  reasons: Readonly<Record<Exclude<CellState, 'ok'>, string>> = REASONS,
): string {
  if (state === 'ok') return ''
  const base = reasons[state]
  const detail = slot?.message ?? ''
  return detail === '' ? base : `${base}：${detail}`
}
