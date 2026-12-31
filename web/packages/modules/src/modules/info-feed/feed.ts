/**
 * @fileoverview 信息流模块的行数据组装逻辑，将推送条目转换为渲染行并按配置排序。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import type { CSSProperties } from 'vue'

import {
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readTrimmedText,
} from '../../shared/config'
import { NO_DATA } from '../../shared/format'
import { reasonOf } from '../../shared/slotState'

import {
  FEED_BUILTIN_LEVELS,
  FEED_UNKNOWN_LEVEL,
  type FeedLevelStyle,
} from './options'

export const FEED_SLOT_KEY = 'feedValues' // 信息流条目的数组绑定槽键

export const FEED_SLOT_FIELDS = ['level', 'text', 'time'] as const // 信息流条目的子槽键清单

/** 信息流行级样式变量名。 */
type IfRowVarName = '--if-level-color'

/** 信息流逐行注入的样式变量映射。 */
export type FeedRowVars = CSSProperties & Partial<Record<IfRowVarName, string>>

export const IF_ROW_VAR_NAMES: readonly IfRowVarName[] = ['--if-level-color'] // 信息流行级样式变量名清单

/** 单条信息流的渲染视图数据。 */
export interface FeedRowView {
  /** 行唯一标识。 */
  key: string
  /** 在推送数组中的原始位次。 */
  index: number
  /** 归一化后的级别词；空串表示未提供级别。 */
  level: string
  /** 级别显示文字；空串表示不显示。 */
  label: string
  /** 正文文本；缺失时显示占位符。 */
  text: string
  /** 点击联动上抛的原始正文；空串表示不上抛。 */
  pickValue: string
  /** 时间文本；空串表示不占时间位。 */
  time: string
  /** 排序权重。 */
  rank: number
  /** 行级样式变量；无颜色时不写入颜色键。 */
  vars: FeedRowVars
  /** 绑定子槽的异常或等待状态。 */
  issue: FeedRowIssue | null
}

/** 信息流条目中未正常取值的子槽状态。 */
export interface FeedRowIssue {
  state: 'pending' | 'error'
  mark: string
  reason: string
}

/** 组装信息流行数据的输入参数。 */
export interface FeedRowsInput {
  config: Record<string, unknown>
  /** 推送条目数组原值。 */
  rows: unknown
  slots?: Readonly<Record<string, ModuleSlotMeta>>
}

// 信息流子槽键对应的中文名称
const SLOT_LABELS: Readonly<Record<(typeof FEED_SLOT_FIELDS)[number], string>> =
  {
    level: '级别',
    text: '内容',
    time: '时间',
  }

/**
 * 拼接指定行和子槽的完整槽位键。
 * @param index 条目位次
 * @param field 子槽名称
 */
function fieldKey(
  index: number,
  field: (typeof FEED_SLOT_FIELDS)[number],
): string {
  return `${FEED_SLOT_KEY}[${String(index)}].${field}`
}

/**
 * 读取指定子槽的可信值；子槽处于非正常状态时忽略其值。
 * @param record 条目原始记录
 * @param index 条目位次
 * @param field 子槽名称
 * @param slots 逐槽状态元信息
 */
function trustedField(
  record: Record<string, unknown>,
  index: number,
  field: (typeof FEED_SLOT_FIELDS)[number],
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined,
): unknown {
  const slot = slots?.[fieldKey(index, field)]
  return slot !== undefined && slot.state !== 'ok' ? undefined : record[field]
}

/**
 * 获取条目首个异常或等待中的子槽状态。
 * @param index 条目位次
 * @param slots 逐槽状态元信息
 */
function issueAt(
  index: number,
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined,
): FeedRowIssue | null {
  for (const state of ['error', 'pending'] as const) {
    for (const field of FEED_SLOT_FIELDS) {
      const slot = slots?.[fieldKey(index, field)]
      if (slot?.state !== state) continue
      return {
        state,
        mark: state === 'error' ? '✕' : '⋯',
        reason: `${SLOT_LABELS[field]}：${reasonOf(state, slot)}`,
      }
    }
  }
  return null
}

/**
 * 根据值数组和逐槽状态计算需要渲染的信息流条数。
 * @param rows 推送条目数组
 * @param slots 逐槽状态元信息
 */
function feedRowCount(
  rows: readonly unknown[],
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined,
): number {
  let count = rows.length
  const pattern = /^feedValues\[(\d+)]\.(?:level|text|time)$/
  for (const key of Object.keys(slots ?? {})) {
    const index = Number(pattern.exec(key)?.[1])
    if (Number.isInteger(index)) count = Math.max(count, index + 1)
  }
  return count
}

/** 级别色板中的单行配置。 */
interface LevelRow {
  key: string
  style: FeedLevelStyle
}

/**
 * 将级别词归一化为去首尾空白的小写字符串。
 * @param raw 级别词原值
 */
function normKey(raw: unknown): string {
  return readTrimmedText(raw).toLowerCase()
}

/**
 * 从级别查找表中查询指定级别的样式，未命中时返回未知级别样式。
 * @param table 级别查找表
 * @param key 归一化后的级别名
 */
function levelOf(
  table: Readonly<Record<string, FeedLevelStyle>>,
  key: string,
): FeedLevelStyle {
  return (
    (Object.hasOwn(table, key) ? table[key] : undefined) ?? FEED_UNKNOWN_LEVEL
  )
}

/**
 * 将色板单行配置解析为级别样式条目，缺失字段沿用内置档默认值。
 * @param raw 色板数组中的单行配置
 */
function toLevelRow(raw: unknown): LevelRow | null {
  const row = readRecord(raw)
  const key = normKey(row.key)
  if (key === '') return null
  const builtin = levelOf(FEED_BUILTIN_LEVELS, key)
  return {
    key,
    style: {
      color: readTrimmedText(row.color) || builtin.color,
      label: readTrimmedText(row.label) || builtin.label,
      rank: readNumber(row.rank, builtin.rank),
    },
  }
}

/**
 * 合并内置级别档与用户色板配置生成查找表，同键以后者为准。
 * @param config 节点配置对象
 */
export function readFeedLevels(
  config: Record<string, unknown>,
): Record<string, FeedLevelStyle> {
  const table: Record<string, FeedLevelStyle> = { ...FEED_BUILTIN_LEVELS }
  for (const raw of readArray(config.levels)) {
    const row = toLevelRow(raw)
    if (row !== null) {
      Object.defineProperty(table, row.key, {
        value: row.style,
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
  }
  return table
}

/**
 * 将单条推送数据转换为渲染行，无内容且无子槽状态的空条目返回 null。
 * @param raw 推送数组中的单条记录
 * @param index 条目原始位次
 * @param levels 级别查找表
 * @param issue 条目首个子槽异常或等待状态
 * @param slots 逐槽状态元信息
 */
function toRow(
  raw: unknown,
  index: number,
  levels: Record<string, FeedLevelStyle>,
  issue: FeedRowIssue | null,
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined,
): FeedRowView | null {
  const record = readRecord(raw)
  const level = normKey(trustedField(record, index, 'level', slots))
  const text = readTrimmedText(trustedField(record, index, 'text', slots))
  const time = readTrimmedText(trustedField(record, index, 'time', slots))
  if (level === '' && text === '' && time === '' && issue === null) return null
  const style = levelOf(levels, level)
  return {
    key: `${String(index)}|${level}|${text}`,
    index,
    level,
    label: style.label,
    text: text === '' ? NO_DATA : text,
    pickValue: text,
    time,
    rank: style.rank,
    vars: style.color === '' ? {} : { '--if-level-color': style.color },
    issue,
  }
}

/**
 * 构建信息流渲染行列表，按配置保持推送顺序或按级别权重降序排列。
 * @param input 节点配置、推送数组与逐槽状态
 */
export function buildFeedRows(input: FeedRowsInput): FeedRowView[] {
  const levels = readFeedLevels(input.config)
  const source = readArray(input.rows)
  const rows: FeedRowView[] = []
  const count = feedRowCount(source, input.slots)
  for (let index = 0; index < count; index += 1) {
    const row = toRow(
      source[index],
      index,
      levels,
      issueAt(index, input.slots),
      input.slots,
    )
    if (row !== null) rows.push(row)
  }
  if (!readBoolean(input.config.sortByRank)) return rows
  return rows.sort((a, b) => b.rank - a.rank || a.index - b.index)
}

/**
 * 读取信息流为空时的占位文案。
 * @param config 节点配置对象
 */
export function readFeedEmptyText(config: Record<string, unknown>): string {
  return readTrimmedText(config.emptyText) || '暂无信息'
}
