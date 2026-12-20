/**
 * @fileoverview 可组合卡片数据格与部件配置的归一化工具及类型定义。
 */
import { resolveImageValue } from '../../shared/assetImage'
import type { CardCellFormat } from '../../cardParts/types'
import {
  readArray,
  readNumber,
  readRecord,
  readText,
} from '../../shared/config'

export const DATA_CARD_CELLS_KEY = 'cells' // 数据格配置键名
export const DATA_CARD_PARTS_KEY = 'parts' // 部件配置键名
export const DATA_CARD_SLOT_KEY = 'cellValues' // 数组绑定槽键名

/** 归一化后的单个数据格配置。 */
export interface CardCell {
  label: string
  icon: string
  group: string
  color: string
  unit: string
  precision: number
  emitValue: string
}

/** 归一化后的单条部件配置。 */
export interface CardPartRow extends Record<string, unknown> {
  kind: string
}

/**
 * 归一化数据格配置列表。
 * @param raw 原始数据格配置数组
 */
export function readCells(raw: unknown): CardCell[] {
  return readArray(raw).map((one) => {
    const row = readRecord(one)
    return {
      label: readText(row.label),
      icon: resolveImageValue(readText(row.icon).trim(), 'icon'),
      group: readText(row.group),
      color: readText(row.color),
      unit: readText(row.unit),
      precision: readNumber(row.precision, 1),
      emitValue: readText(row.emitValue),
    }
  })
}

/**
 * 归一化部件配置列表，忽略缺少部件类型的记录。
 * @param raw 原始部件配置数组
 */
export function readParts(raw: unknown): CardPartRow[] {
  return readArray(raw).flatMap((one) => {
    const row = readRecord(one)
    const kind = readText(row.kind)
    return kind === '' ? [] : [{ ...row, kind }]
  })
}

/** 卡片级默认格式配置。 */
export interface CardFormatDefaults {
  emptyText: string
  thousands: boolean
  fixedDecimals: boolean
}

/**
 * 合并数据格与卡片级的格式配置。
 * @param cell 归一化后的数据格
 * @param card 卡片级默认格式配置
 */
export function cellFormat(
  cell: CardCell,
  card: CardFormatDefaults,
): CardCellFormat {
  return {
    unit: cell.unit,
    precision: cell.precision,
    emptyText: card.emptyText,
    thousands: card.thousands,
    fixedDecimals: card.fixedDecimals,
  }
}
