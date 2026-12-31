/** @fileoverview 台账数据表格的单元格取值格式化、样本状态判断、人工修正角标与重算回执文案工具。 */

import type {
  DatasetColumn,
  DatasetOverride,
  DatasetRecomputeJob,
  DatasetRecord,
} from '@dt/contracts'

import { formatDateTime } from '@/utils/datetime'
import type { DatasetRowRef } from '@/api/dataset'

/** 供表格组件渲染的台账数据行。 */
export interface RecordRow {
  id: string
  /** 格式化后的本地数据时间。 */
  time: string
  record: DatasetRecord
}

/**
 * 将台账记录列表转换为表格行列表。
 * @param records 台账记录列表
 */
export function toRecordRows(records: readonly DatasetRecord[]): RecordRow[] {
  return records.map((record) => ({
    id: record.locator_ts
      ? `${record.row_id}|${record.locator_ts}`
      : record.row_id,
    time: formatDateTime(record.ts),
    record,
  }))
}

/**
 * 构造台账记录的行定位引用。
 * @param tableId 台账 ID
 * @param record 台账记录
 */
export function recordRowRef(
  tableId: string,
  record: DatasetRecord,
): DatasetRowRef {
  const row = { tableId, rowId: record.row_id, ts: record.ts }
  return record.locator_ts ? { ...row, locatorTs: record.locator_ts } : row
}

/**
 * 获取指定单元格的计算错误消息；无错误时返回 null。
 * @param record 台账记录
 * @param key 列标识
 */
export function computeErrorOf(
  record: DatasetRecord,
  key: string,
): string | null {
  return record.compute_error?.[key] ?? null
}

/**
 * 读取指定单元格的展示原始值。
 * @param column 列定义
 * @param record 台账记录
 */
export function cellValue(
  column: DatasetColumn,
  record: DatasetRecord,
): unknown {
  const bag = column.source === 'formula' ? record.computed : record.values
  return bag[column.key]
}

const FALLBACK_DECIMALS = 6 // 未配置小数位时的默认展示精度

/**
 * 将单元格值格式化为展示字符串。
 * @param value 单元格原始值
 * @param column 列定义
 */
export function formatCell(value: unknown, column: DatasetColumn): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number') return formatNumber(value, column.decimals)
  if (typeof value === 'string') return value
  if (typeof value === 'bigint') return value.toString()
  return JSON.stringify(value) ?? '—'
}

/**
 * 按指定小数位格式化数值。
 * @param value 数值
 * @param decimals 展示小数位，null 表示不固定小数位
 */
function formatNumber(value: number, decimals: number | null): string {
  if (!Number.isFinite(value)) return String(value)
  if (decimals !== null) return value.toFixed(decimals)
  return Number.isInteger(value)
    ? String(value)
    : String(Number(value.toFixed(FALLBACK_DECIMALS)))
}

/** 单元格样本数等级。 */
export type SampleLevel = 'unknown' | 'ok' | 'low' | 'empty'

export const LOW_SAMPLE_ABS = 3 // 判定样本偏少的绝对数量阈值
export const LOW_SAMPLE_RATIO = 0.2 // 判定样本偏少的相对中位数比例
export const LOW_SAMPLE_RATIO_MIN_MEDIAN = 10 // 启用相对比例判断的最小中位数

const SAMPLE_SENSITIVE = new Set(['avg', 'min', 'max', 'sum']) // 对样本数量敏感的聚合口径

/** 判定样本数等级所需的上下文。 */
export interface SampleContext {
  agg: string
  /** 当前页该列样本数的中位数，无基准时为 null。 */
  median: number | null
}

/**
 * 判定指定单元格的样本数等级。
 * @param count 样本数，未提供时视为未知
 * @param context 聚合口径与中位数基准
 */
export function sampleLevel(
  count: number | undefined,
  context: SampleContext,
): SampleLevel {
  if (count === undefined || !Number.isFinite(count) || count < 0) {
    return 'unknown'
  }
  if (count === 0) return 'empty'
  if (!SAMPLE_SENSITIVE.has(context.agg)) return 'ok'
  if (count < LOW_SAMPLE_ABS) return 'low'
  const median = context.median
  if (
    median !== null &&
    median >= LOW_SAMPLE_RATIO_MIN_MEDIAN &&
    count < median * LOW_SAMPLE_RATIO
  ) {
    return 'low'
  }
  return 'ok'
}

/**
 * 获取样本数等级对应的悬停提示文案。
 * @param count 样本数
 * @param level 样本数等级
 */
export function sampleTip(
  count: number | undefined,
  level: SampleLevel,
): string {
  if (level === 'empty') {
    return '本周期未采集到样本，暂时无法生成汇总值。'
  }
  if (level === 'low') {
    return `当前值仅由 ${String(count)} 个样本汇总得出，代表性有限。`
  }
  return ''
}

/**
 * 计算数值数组的中位数；空数组返回 null。
 * @param list 数值列表
 */
export function medianOf(list: readonly number[]): number | null {
  const sorted = [...list].sort((left, right) => left - right)
  if (sorted.length === 0) return null
  const mid = sorted.length >> 1
  const upper = sorted[mid]
  if (upper === undefined) return null
  if (sorted.length % 2 === 1) return upper
  const lower = sorted[mid - 1]
  return lower === undefined ? upper : (lower + upper) / 2
}

/**
 * 计算当前页各列的正样本数中位数映射。
 * @param columns 列定义列表
 * @param rows 当前页数据行列表
 */
export function sampleMedians(
  columns: readonly DatasetColumn[],
  rows: readonly RecordRow[],
): Record<string, number | null> {
  const out: Record<string, number | null> = {}
  for (const column of columns) {
    const counts: number[] = []
    for (const row of rows) {
      const count = row.record.samples?.[column.key]
      if (count !== undefined && Number.isFinite(count) && count > 0) {
        counts.push(count)
      }
    }
    out[column.key] = medianOf(counts)
  }
  return out
}

/**
 * 获取指定单元格的人工修正记录；不存在时返回 null。
 * @param record 台账记录
 * @param key 列标识
 */
export function overrideOf(
  record: DatasetRecord,
  key: string,
): DatasetOverride | null {
  return record.overrides?.[key] ?? null
}

/**
 * 判断修正记录是否来自数据迁移导入。
 * @param entry 人工修正记录
 */
export function isMigrationOverride(entry: DatasetOverride): boolean {
  return entry.by === null
}

/** 人工修正角标的图标、样式与提示信息。 */
export interface OverrideBadge {
  /** 图标名称。 */
  icon: 'pencil' | 'database'
  /** 角标颜色样式类。 */
  toneClass: string
  /** 无障碍与标题使用的短标签。 */
  label: string
  tip: string
}

/**
 * 构建人工修正记录对应的角标展示信息。
 * @param entry 人工修正记录
 */
export function overrideBadge(entry: DatasetOverride): OverrideBadge {
  const at = formatDateTime(entry.at)
  if (isMigrationOverride(entry)) {
    return {
      icon: 'database',
      toneClass: 'text-text-disabled',
      label: '数据迁移标记',
      tip: `此修正值于 ${at} 通过数据迁移导入。撤销后将恢复原始采集值。`,
    }
  }
  const who = entry.by_name?.trim() ?? ''
  const base = `由 ${who === '' ? '未知用户' : who} 于 ${at} 人工修正`
  const reason = entry.reason?.trim() ?? ''
  return {
    icon: 'pencil',
    toneClass: 'text-accent-primary',
    label: '人工修正',
    tip: reason === '' ? base : `${base}；原因：${reason}`,
  }
}

/** 撤销单格修正时的目标单元格信息。 */
export interface RevokeTarget {
  row: RecordRow
  columnKey: string
  columnName: string
}

/**
 * 生成撤销单格人工修正的确认文案。
 * @param target 目标单元格信息
 */
export function revokeCellMessage(target: RevokeTarget): string {
  const { row } = target
  const entry = overrideOf(row.record, target.columnKey)
  const head = `撤销「${target.columnName}」在 ${row.time} 的人工修正？`
  const tail =
    '撤销后将恢复原始采集值，显示结果可能变化。若对应周期无采集记录，单元格将留空。'
  if (entry !== null && isMigrationOverride(entry)) {
    return `${head}此修正值由数据迁移导入。${tail}`
  }
  return `${head}${tail}`
}

/** 当前页人工修正统计结果。 */
export interface OverrideStats {
  total: number
  /** 数据迁移导入的修正单元格数。 */
  migration: number
  /** 当前页存在修正角标的列标识列表。 */
  keys: string[]
}

/**
 * 统计当前页有效列上的人工修正数量与涉及列。
 * @param columns 列定义列表
 * @param rows 当前页数据行列表
 */
export function overrideStats(
  columns: readonly DatasetColumn[],
  rows: readonly RecordRow[],
): OverrideStats {
  let total = 0
  let migration = 0
  const keys: string[] = []
  for (const column of columns) {
    let seen = false
    for (const row of rows) {
      const entry = overrideOf(row.record, column.key)
      if (entry === null) continue
      total += 1
      seen = true
      if (isMigrationOverride(entry)) migration += 1
    }
    if (seen) keys.push(column.key)
  }
  return { total, migration, keys }
}

/** UTC RFC3339 时间范围，空串表示不限。 */
export interface RecordRange {
  since: string
  until: string
}

/**
 * 判断时间范围的起止时刻是否倒置。
 * @param since 起始时间（UTC RFC3339），空串表示不限
 * @param until 结束时间（UTC RFC3339），空串表示不限
 */
export function isRangeInverted(since: string, until: string): boolean {
  if (since === '' || until === '') return false
  const from = Date.parse(since)
  const to = Date.parse(until)
  if (Number.isNaN(from) || Number.isNaN(to)) return false
  return from > to
}

/**
 * 计算当前页记录的最早与最晚数据时间范围。
 * @param rows 当前页数据行列表
 */
export function pageRange(rows: readonly RecordRow[]): RecordRange {
  const stamps = rows
    .map((row) => row.record.ts)
    .sort((left, right) => (left < right ? -1 : Number(left > right)))
  const first = stamps[0]
  const last = stamps[stamps.length - 1]
  if (first === undefined || last === undefined) return { since: '', until: '' }
  return { since: first, until: last }
}

/** 回执文案与部分完成标识。 */
export interface Receipt {
  text: string
  /** 是否存在未完成或失败项。 */
  isPartial: boolean
}

/**
 * 根据重算任务终态生成回执文案与完成状态。
 * @param outcome 终态重算任务信息
 */
export function recomputeReceipt(
  outcome: Pick<
    DatasetRecomputeJob,
    'recomputed' | 'failed' | 'is_truncated' | 'limit'
  >,
): Receipt {
  const head = `已重算 ${String(outcome.recomputed)} 行`
  if (outcome.is_truncated) {
    return {
      text: `${head}。本次已达到 ${String(outcome.limit)} 行的处理上限，仍有未完成的记录。请继续执行重算。`,
      isPartial: true,
    }
  }
  if (outcome.failed > 0) {
    return {
      text: `${head}，其中 ${String(outcome.failed)} 行计算失败，已在表格中标记为「计算失败」。`,
      isPartial: true,
    }
  }
  return { text: head, isPartial: false }
}
