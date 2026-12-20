/** @fileoverview info-list 读数格展示文本与状态生成。 */
import type { ModuleSlotMeta } from '@dt/contracts'

import { fmtNumber, fmtTrim, isPresent, NO_DATA } from '../../shared/format'
import { cellState, reasonOf, type CellState } from '../../shared/slotState'

export {
  CELL_STATES,
  REASONS,
  cellState,
  reasonOf,
  type CellState,
} from '../../shared/slotState'

/** 单个读数格的展示数据。 */
export interface ReadingView {
  state: CellState
  text: string
  unit: string
  reason: string
}

/** 单个读数格的计算输入。 */
export interface ReadingInput {
  slot: ModuleSlotMeta | undefined
  raw: unknown
  hasSlots: boolean
  unit: string
  precision: number
  grouping: boolean
}

/**
 * 按精度与分组选项格式化数值文本。
 * @param raw 待格式化的原值
 * @param precision 最多保留的小数位数
 * @param grouping 是否启用千分位分组
 */
export function numberText(
  raw: unknown,
  precision: number,
  grouping: boolean,
): string {
  return grouping ? fmtNumber(raw, precision) : fmtTrim(raw, precision)
}

/**
 * 生成有值状态下的展示文本。
 * @param raw 槽位原值
 * @param precision 最多保留的小数位数
 * @param grouping 是否启用千分位分组
 */
function valueText(raw: unknown, precision: number, grouping: boolean): string {
  if (isPresent(raw)) return numberText(raw, precision, grouping)
  if (typeof raw === 'boolean') return raw ? 'true' : 'false'
  if (typeof raw === 'string' && raw.trim() !== '') return raw
  return NO_DATA
}

/**
 * 生成非正常读数状态的占位视图。
 * @param state 非正常状态档位
 * @param slot 槽位元数据
 */
export function absentReading(
  state: Exclude<CellState, 'ok'>,
  slot?: ModuleSlotMeta,
): ReadingView {
  return { state, text: NO_DATA, unit: '', reason: reasonOf(state, slot) }
}

/**
 * 判断原值是否包含可展示内容。
 * @param raw 待检查的槽位原值
 */
function hasDisplayValue(raw: unknown): boolean {
  return (
    isPresent(raw) ||
    typeof raw === 'boolean' ||
    (typeof raw === 'string' && raw.trim() !== '')
  )
}

/**
 * 生成单个读数格的状态、文本、单位与缺值原因。
 * @param input 槽位元数据、原值与格式选项
 */
export function readingOf(input: ReadingInput): ReadingView {
  const state = cellState(input.slot, input.raw, input.hasSlots)
  if (state !== 'ok') return absentReading(state, input.slot)
  return {
    state,
    text: valueText(input.raw, input.precision, input.grouping),
    unit: hasDisplayValue(input.raw) ? input.unit : '',
    reason: '',
  }
}
