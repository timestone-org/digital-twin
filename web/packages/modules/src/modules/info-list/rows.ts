/**
 * @fileoverview info-list 行数据组装、筛选、排序与迟滞状态协调工具。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import type { CSSProperties } from 'vue'

import { resolveImageValue } from '../../shared/assetImage'
import {
  readArray,
  readBoolean,
  readEnum,
  readLooseNumber,
  readNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../shared/config'
import { fmtClock, fmtTrim, isPresent, toNumOrNull } from '../../shared/format'
import {
  isAlarmLevel,
  SEVERITY_RANK,
  type ThresholdLevel,
} from '../../shared/thresholds'

import type { ListLook } from './look'
import {
  LIST_ALARM_ON_VALUES,
  LIST_ROW_FILTER_VALUES,
  LIST_ROW_SORT_VALUES,
  LIST_SUB_SOURCE_VALUES,
  LIST_TIME_SOURCE_VALUES,
  type ListAlarmOn,
  type ListRowFilter,
  type ListRowSort,
  type ListSubSource,
  type ListTimeSource,
} from './options'
import {
  buildBadge,
  buildMeter,
  isRowAlarming,
  type BadgeBuild,
  type BadgeView,
  type MeterInput,
  type MeterView,
} from './rowAlarm'
import {
  absentReading,
  readingOf,
  numberText,
  reasonOf,
  type CellState,
  type ReadingView,
} from './rowValue'
import {
  evaluateValueRules,
  normalizeValueRules,
  type ValueHit,
  type ValueRule,
} from './rules'

export const LIST_SLOT_KEY = 'listValues' // 行读数的数组绑定槽键

export const LIST_ITEMS_KEY = 'items' // 行列表配置键

// 单行支持的子槽字段列表
export const LIST_SLOT_FIELDS = [
  'value',
  'aux',
  'aux2',
  'aux3',
  'status',
  'name',
  'text',
  'time',
  'extra1',
  'extra2',
  'extra3',
] as const
/** 单行子槽字段名。 */
export type ListSlotField = (typeof LIST_SLOT_FIELDS)[number]

export const MAX_EXTRAS = 3 // 扩展指标最大格数

const EXTRA_FIELDS = ['extra1', 'extra2', 'extra3'] as const // 扩展指标对应子槽字段

const MAX_PRECISION = 6 // 数值最大小数位
const MAX_HOLD_SECONDS = 300 // 迟滞保持最大秒数
const SECOND_MS = 1000 // 每秒毫秒数

const NO_RANK = -1 // 未命中规则时的默认严重度权重

/** 逐行 CSS 变量名。 */
type IlRowVarName = '--il-row-color' | '--il-hit-color'

/** 逐行 CSS 变量样式集合。 */
export type ListRowVars = CSSProperties & Partial<Record<IlRowVarName, string>>

// 逐行 CSS 变量名清单
export const IL_ROW_VAR_NAMES: readonly IlRowVarName[] = [
  '--il-row-color',
  '--il-hit-color',
]

/** 归一化后的单行配置。 */
export interface ListItem {
  label: string
  unit: string
  precision: number
  tag: string
  group: string
  color: string
  icon: string
  min: number | null
  max: number | null
  target: number | null
  desc: string
  emitValue: string
}

/** 扩展指标项配置。 */
export interface ExtraSpec {
  label: string
  unit: string
  precision: number
}

/** 扩展指标项展示数据。 */
export interface ExtraView {
  key: string
  label: string
  text: string
  unit: string
}

/** 单行完整展示视图数据。 */
export interface ListRow {
  key: string
  index: number
  label: string
  group: string
  tag: string
  desc: string
  time: string
  icon: string
  numericValue: number | null
  value: ReadingView
  sub: ReadingView
  subLabel: string
  badge: BadgeView
  meter: MeterView
  meter2: MeterView
  extras: ExtraView[]
  alarmText: string
  level: ThresholdLevel | null
  rank: number
  judgmentState: CellState
  blink: boolean
  isAlarm: boolean
  emitValue: string
  vars: ListRowVars
  issue: ListRowIssue | null
}

/** 行内子槽的非正常状态摘要。 */
export interface ListRowIssue {
  state: 'pending' | 'error'
  mark: string
  reason: string
}

// 子槽字段中文名称映射
const SLOT_LABELS: Readonly<Record<ListSlotField, string>> = {
  value: '主读数',
  aux: '副读数 1',
  aux2: '副读数 2',
  aux3: '副读数 3',
  status: '设备状态',
  name: '行名',
  text: '描述',
  time: '时刻',
  extra1: '扩展 1',
  extra2: '扩展 2',
  extra3: '扩展 3',
}

/** 组装全部行视图的输入。 */
export interface ListRowsInput {
  config: Record<string, unknown>
  rows: unknown
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
  look: ListLook
}

/** 筛选、排序、时刻来源与迟滞策略。 */
export interface ListPolicy {
  filter: ListRowFilter
  sort: ListRowSort
  timeSource: ListTimeSource
  holdMs: number
}

/** 单行在迟滞表中的状态记录。 */
export interface HoldEntry {
  key: string
  since: number
  active: boolean
  clearedAt: number | null
}

/** 单次迟滞协调结果。 */
export interface HoldResult {
  entries: HoldEntry[]
  nextWakeMs: number | null
}

/** 告警行迟滞状态存储器。 */
export interface HoldStore {
  /**
   * 协调当前活动行键与迟滞保持状态。
   * @param activeKeys 当前命中筛选的行键列表
   * @param nowMs 当前 UTC 毫秒时间戳
   * @param holdMs 迟滞保持毫秒数
   */
  reconcile(
    activeKeys: readonly string[],
    nowMs: number,
    holdMs: number,
  ): HoldResult
  /** 清空全部迟滞状态记录。 */
  dispose(): void
}

/** 筛选与排序后的行选择参数。 */
export interface ListView {
  keys: readonly string[]
  since: Readonly<Record<string, number>>
  sort: ListRowSort
  timeSource: ListTimeSource
}

/** 空态提示文案的计算输入。 */
export interface ListEmptyInput {
  config: Record<string, unknown>
  rows: readonly ListRow[]
  shown: number
}

/** 行构建期间共享的配置与派生上下文。 */
interface RowContext {
  raws: readonly unknown[]
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
  hasSlots: boolean
  look: ListLook
  rules: readonly ValueRule[]
  extras: readonly ExtraSpec[]
  subSource: ListSubSource
  subLabel: string
  alarmOn: ListAlarmOn
  timeSource: ListTimeSource
  grouping: boolean
  shareBasis: number
  anyValue: boolean
  seen: Map<string, number>
}

/**
 * 将数值限制在指定闭区间内。
 * @param value 待限制的数值
 * @param low 下界
 * @param high 上界
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

export { CELL_STATES, type CellState, type ReadingView } from './rowValue'
export {
  IL_BADGE_VAR_NAMES,
  type BadgeView,
  type ListBadgeVars,
  type MeterView,
} from './rowAlarm'

/**
 * 生成指定行与子槽对应的绑定字段键。
 * @param index 归一化后的行下标
 * @param field 子槽字段名
 */
export function listFieldKey(index: number, field: ListSlotField): string {
  return `${LIST_SLOT_KEY}[${index}].${field}`
}

/**
 * 将单条原始行配置归一化为行配置对象。
 * @param raw 原始行配置
 */
function toItem(raw: unknown): ListItem {
  const row = readRecord(raw)
  const range = readRecord(row.range)
  return {
    label: readTrimmedText(row.label),
    unit: readText(row.unit),
    precision: clamp(
      Math.round(readNumber(row.precision, 1)),
      0,
      MAX_PRECISION,
    ),
    tag: readTrimmedText(row.tag),
    group: readTrimmedText(row.group),
    color: readTrimmedText(row.color),
    icon: resolveImageValue(readTrimmedText(row.icon), 'icon'),
    min: readLooseNumber(range.min),
    max: readLooseNumber(range.max),
    target: readLooseNumber(range.target),
    desc: readTrimmedText(row.desc),
    emitValue: readTrimmedText(row.emitValue),
  }
}

/**
 * 归一化行配置列表。
 * @param raw 原始行配置数组
 */
export function readListItems(raw: unknown): ListItem[] {
  return readArray(raw).map(toItem)
}

/**
 * 归一化单项扩展指标配置。
 * @param raw 原始扩展指标配置
 */
function toExtra(raw: unknown): ExtraSpec {
  const row = readRecord(raw)
  return {
    label: readTrimmedText(row.label),
    unit: readText(row.unit),
    precision: clamp(
      Math.round(readNumber(row.precision, 1)),
      0,
      MAX_PRECISION,
    ),
  }
}

/**
 * 读取最多三项扩展指标配置。
 * @param config 模块配置对象
 */
export function readExtras(config: Record<string, unknown>): ExtraSpec[] {
  return readArray(config.extras).slice(0, MAX_EXTRAS).map(toExtra)
}

/**
 * 计算行未命名时的展示名称。
 * @param item 归一化行配置
 * @param index 行下标
 */
function displayLabel(item: ListItem, index: number): string {
  return item.label === '' ? `点位 ${index + 1}` : item.label
}

/**
 * 读取指定行子槽的原始注入值。
 * @param ctx 行构建上下文
 * @param index 行下标
 * @param field 子槽字段名
 */
function rawAt(ctx: RowContext, index: number, field: ListSlotField): unknown {
  const row = ctx.raws[index]
  return row === undefined ? undefined : readRecord(row)[field]
}

/**
 * 读取指定行子槽的元数据。
 * @param ctx 行构建上下文
 * @param index 行下标
 * @param field 子槽字段名
 */
function slotAt(
  ctx: RowContext,
  index: number,
  field: ListSlotField,
): ModuleSlotMeta | undefined {
  return ctx.slots?.[listFieldKey(index, field)]
}

/**
 * 仅在槽位状态可信时返回原始值。
 * @param raw 原始值
 * @param slot 槽位元数据
 */
function trustedSlotValue(
  raw: unknown,
  slot: ModuleSlotMeta | undefined,
): unknown {
  return slot !== undefined && slot.state !== 'ok' ? undefined : raw
}

/**
 * 读取指定行子槽的可信原始值。
 * @param ctx 行构建上下文
 * @param index 行下标
 * @param field 子槽字段名
 */
function trustedRaw(
  ctx: RowContext,
  index: number,
  field: ListSlotField,
): unknown {
  return trustedSlotValue(rawAt(ctx, index, field), slotAt(ctx, index, field))
}

/**
 * 读取文本子槽的可信展示文案，绑定异常时返回空串。
 * @param ctx 行构建上下文
 * @param index 行下标
 * @param field 文本子槽字段名
 * @param fallback 回落静态文本
 */
function trustedText(
  ctx: RowContext,
  index: number,
  field: 'name' | 'text' | 'time',
  fallback: string,
): string {
  const slot = slotAt(ctx, index, field)
  if (slot !== undefined && slot.state !== 'ok') return ''
  return pickText(rawAt(ctx, index, field), fallback)
}

/**
 * 优先选用非空白绑定文本，否则回落到默认文本。
 * @param bound 绑定原始值
 * @param fallback 默认文本
 */
function pickText(bound: unknown, fallback: string): string {
  const text = readTrimmedText(bound)
  return text === '' ? fallback : text
}

/**
 * 计算单行副读数视图。
 * @param item 归一化行配置
 * @param index 行下标
 * @param ctx 行构建上下文
 */
function subReading(
  item: ListItem,
  index: number,
  ctx: RowContext,
): ReadingView {
  const source = ctx.subSource
  if (source === 'target') {
    if (item.target === null) return absentReading('unbound')
    const text = numberText(item.target, item.precision, ctx.grouping)
    return { state: 'ok', text, unit: item.unit, reason: '' }
  }
  if (source === 'text') {
    const slot = slotAt(ctx, index, 'text')
    if (slot !== undefined && slot.state !== 'ok') {
      return absentReading(slot.state, slot)
    }
    const text = pickText(rawAt(ctx, index, 'text'), item.desc)
    if (text === '') return absentReading('unbound')
    return { state: 'ok', text, unit: '', reason: '' }
  }
  return readingOf({
    slot: slotAt(ctx, index, source),
    raw: rawAt(ctx, index, source),
    hasSlots: ctx.hasSlots,
    unit: '',
    precision: item.precision,
    grouping: ctx.grouping,
  })
}

/**
 * 获取参与规则判定的原始值。
 * @param item 归一化行配置
 * @param index 行下标
 * @param ctx 行构建上下文
 */
function judgedRaw(item: ListItem, index: number, ctx: RowContext): unknown {
  if (ctx.alarmOn === 'value') return rawAt(ctx, index, 'value')
  if (ctx.subSource === 'target') return item.target
  if (ctx.subSource === 'text') return null
  return rawAt(ctx, index, ctx.subSource)
}

/**
 * 计算单行主读数、副读数及命中的值规则。
 * @param item 归一化行配置
 * @param index 行下标
 * @param ctx 行构建上下文
 */
function readingsOf(
  item: ListItem,
  index: number,
  ctx: RowContext,
): {
  value: ReadingView
  sub: ReadingView
  hit: ValueHit | null
  judgmentState: CellState
} {
  const value = readingOf({
    slot: slotAt(ctx, index, 'value'),
    raw: rawAt(ctx, index, 'value'),
    hasSlots: ctx.hasSlots,
    unit: item.unit,
    precision: item.precision,
    grouping: ctx.grouping,
  })
  const sub = subReading(item, index, ctx)
  const judged = ctx.alarmOn === 'value' ? value : sub
  const hit =
    judged.state === 'ok'
      ? evaluateValueRules(judgedRaw(item, index, ctx), ctx.rules)
      : null
  return { value, sub, hit, judgmentState: judged.state }
}

/**
 * 按时刻来源策略格式化单行时刻文本。
 * @param index 行下标
 * @param ctx 行构建上下文
 */
function timeOf(index: number, ctx: RowContext): string {
  if (ctx.timeSource === 'bound') {
    return trustedText(ctx, index, 'time', '')
  }
  if (ctx.timeSource !== 'sample') return ''
  const at = slotAt(ctx, index, 'value')?.timestampMs
  return at === undefined ? '' : fmtClock(at)
}

/**
 * 生成单行可见的扩展指标视图列表。
 * @param index 行下标
 * @param ctx 行构建上下文
 */
function extrasOf(index: number, ctx: RowContext): ExtraView[] {
  const out: ExtraView[] = []
  EXTRA_FIELDS.forEach((field, slot) => {
    const spec = ctx.extras[slot]
    if (spec === undefined) return
    const raw = trustedRaw(ctx, index, field)
    if (!isPresent(raw)) return
    out.push({
      key: `${slot}:${spec.label}`,
      label: spec.label,
      text: fmtTrim(raw, spec.precision),
      unit: spec.unit,
    })
  })
  return out
}

/**
 * 生成单行主副两条进度条视图。
 * @param item 归一化行配置
 * @param index 行下标
 * @param ctx 行构建上下文
 */
function metersOf(
  item: ListItem,
  index: number,
  ctx: RowContext,
): { meter: MeterView; meter2: MeterView } {
  const input: MeterInput = {
    value: toNumOrNull(trustedRaw(ctx, index, 'value')),
    aux: toNumOrNull(trustedRaw(ctx, index, 'aux')),
    aux2: toNumOrNull(trustedRaw(ctx, index, 'aux2')),
    aux3: toNumOrNull(trustedRaw(ctx, index, 'aux3')),
    min: item.min,
    max: item.max,
    shareBasis: ctx.shareBasis,
    anyValue: ctx.anyValue,
  }
  const { meter } = ctx.look
  return {
    meter: buildMeter({
      meter,
      source: meter.source,
      label: meter.label,
      input,
    }),
    meter2: buildMeter({
      meter,
      source: meter.source2,
      label: meter.label2,
      input,
    }),
  }
}

/**
 * 生成单行的状态徽章、告警标记与严重度信息。
 * @param build 徽章构建输入
 */
function alarmOf(build: BadgeBuild): {
  badge: BadgeView
  isAlarm: boolean
  alarmText: string
  level: ThresholdLevel | null
  rank: number
  blink: boolean
} {
  const hit = build.hit
  return {
    badge: buildBadge(build),
    isAlarm: isRowAlarming(build),
    alarmText: hit?.label ?? '',
    level: hit?.level ?? null,
    rank: hit === null ? NO_RANK : SEVERITY_RANK[hit.level],
    blink: hit?.blink ?? false,
  }
}

/**
 * 根据行身份字段生成稳定签名。
 * @param item 归一化行配置
 */
function rowSignature(item: ListItem): string {
  return [item.emitValue, item.label, item.unit, item.group, item.tag].join('␟')
}

/**
 * 生成同配置去重后的行唯一键。
 * @param item 归一化行配置
 * @param ctx 行构建上下文
 */
function rowKey(item: ListItem, ctx: RowContext): string {
  const signature = rowSignature(item)
  const seen = ctx.seen.get(signature) ?? 0
  ctx.seen.set(signature, seen + 1)
  return seen === 0 ? signature : `${signature}#${seen}`
}

/**
 * 计算单行注入的 CSS 变量集合。
 * @param item 归一化行配置
 * @param hit 命中的值规则结果
 */
function rowVars(item: ListItem, hit: ValueHit | null): ListRowVars {
  const vars: ListRowVars = {}
  const rowColor = item.color !== '' ? item.color : (hit?.color ?? '')
  if (rowColor !== '') vars['--il-row-color'] = rowColor
  if (hit !== null) vars['--il-hit-color'] = hit.color
  return vars
}

/**
 * 提取单行内优先级最高的非正常子槽状态摘要。
 * @param index 行下标
 * @param ctx 行构建上下文
 */
function rowIssue(index: number, ctx: RowContext): ListRowIssue | null {
  for (const state of ['error', 'pending'] as const) {
    for (const field of LIST_SLOT_FIELDS) {
      const slot = slotAt(ctx, index, field)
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
 * 组装单行的完整展示视图数据。
 * @param item 归一化行配置
 * @param index 行下标
 * @param ctx 行构建上下文
 */
function toRow(item: ListItem, index: number, ctx: RowContext): ListRow {
  const parts = readingsOf(item, index, ctx)
  const build: BadgeBuild = {
    look: ctx.look.badge,
    status: trustedRaw(ctx, index, 'status'),
    hit: parts.hit,
  }
  return {
    key: rowKey(item, ctx),
    index,
    label: trustedText(ctx, index, 'name', displayLabel(item, index)),
    group: item.group,
    tag: item.tag,
    desc: trustedText(ctx, index, 'text', item.desc),
    time: timeOf(index, ctx),
    icon: item.icon,
    numericValue:
      parts.value.state === 'ok'
        ? toNumOrNull(rawAt(ctx, index, 'value'))
        : null,
    value: parts.value,
    sub: parts.sub,
    subLabel: ctx.subLabel,
    judgmentState: parts.judgmentState,
    ...alarmOf(build),
    ...metersOf(item, index, ctx),
    extras: extrasOf(index, ctx),
    emitValue: item.emitValue,
    vars: rowVars(item, parts.hit),
    issue: rowIssue(index, ctx),
  }
}

/**
 * 统计占比计算所需的正数合计与有效值标记。
 * @param values 全表主读数数值列表
 */
function shareBasis(values: readonly (number | null)[]): {
  basis: number
  any: boolean
} {
  let basis = 0
  let any = false
  for (const value of values) {
    if (value === null) continue
    any = true
    if (value > 0) basis += value
  }
  return { basis, any }
}

/**
 * 构造行列表构建期间共享的上下文对象。
 * @param input 行列表组装输入
 * @param items 归一化行配置列表
 */
function rowContext(
  input: ListRowsInput,
  items: readonly ListItem[],
): RowContext {
  const raws = readArray(input.rows)
  const share = shareBasis(
    items.map((_, index) =>
      toNumOrNull(
        trustedSlotValue(
          readRecord(raws[index]).value,
          input.slots?.[listFieldKey(index, 'value')],
        ),
      ),
    ),
  )
  return {
    raws,
    slots: input.slots,
    hasSlots: input.slots !== undefined,
    look: input.look,
    rules: normalizeValueRules(input.config.rules),
    extras: readExtras(input.config),
    subSource: readEnum(input.config.subSource, LIST_SUB_SOURCE_VALUES, 'aux'),
    subLabel: readTrimmedText(input.config.subLabel),
    alarmOn: readEnum(input.config.alarmOn, LIST_ALARM_ON_VALUES, 'value'),
    timeSource: readListPolicy(input.config).timeSource,
    grouping: readBoolean(input.config.thousands, true),
    shareBasis: share.basis,
    anyValue: share.any,
    seen: new Map<string, number>(),
  }
}

/**
 * 按文档序组装全部行的未筛选视图列表。
 * @param input 配置、数据行、槽位元数据与外观配置
 */
export function buildListRows(input: ListRowsInput): ListRow[] {
  const items = readListItems(input.config[LIST_ITEMS_KEY])
  const ctx = rowContext(input, items)
  return items.map((item, index) => toRow(item, index, ctx))
}

/**
 * 读取列表的筛选、排序、时刻来源与迟滞策略。
 * @param config 模块配置对象
 */
export function readListPolicy(config: Record<string, unknown>): ListPolicy {
  const seconds = clamp(readNumber(config.holdSeconds, 0), 0, MAX_HOLD_SECONDS)
  const filter = readEnum(config.rowFilter, LIST_ROW_FILTER_VALUES, 'all')
  const timeSource = readEnum(
    config.timeSource,
    LIST_TIME_SOURCE_VALUES,
    'sample',
  )
  return {
    filter,
    sort: readEnum(config.rowSort, LIST_ROW_SORT_VALUES, 'docOrder'),
    timeSource:
      filter === 'all' && timeSource === 'alarmSince' ? 'sample' : timeSource,
    holdMs: seconds * SECOND_MS,
  }
}

/**
 * 判断单行是否满足当前筛选条件。
 * @param row 待判断的行视图
 * @param filter 当前筛选模式
 */
export function isRowKept(row: ListRow, filter: ListRowFilter): boolean {
  if (filter === 'all') return true
  if (row.judgmentState !== 'ok') return true
  if (row.level === null) return false
  return filter === 'hit' || isAlarmLevel(row.level)
}

/**
 * 按严重度降序比较两行，同级保持配置序。
 * @param left 左侧行
 * @param right 右侧行
 */
function bySeverity(left: ListRow, right: ListRow): number {
  return right.rank - left.rank || left.index - right.index
}

/**
 * 为行视图补充迟滞记录中的告警起始时刻。
 * @param row 行视图
 * @param since 行键到起始时间戳的映射
 */
function withSince(
  row: ListRow,
  since: Readonly<Record<string, number>>,
): ListRow {
  const at = since[row.key]
  return at === undefined ? row : { ...row, time: fmtClock(at) }
}

/**
 * 筛选并按指定策略排序最终展示的行列表。
 * @param rows 全量行视图
 * @param view 选中行键、起始时刻、排序与时刻来源
 */
export function selectRows(
  rows: readonly ListRow[],
  view: ListView,
): ListRow[] {
  const keep = new Set(view.keys)
  const picked = rows
    .filter((row) => keep.has(row.key))
    .map((row) =>
      view.timeSource === 'alarmSince' ? withSince(row, view.since) : row,
    )
  if (view.sort === 'valueDesc') {
    return picked.sort(
      (a, b) =>
        (b.numericValue ?? -Infinity) - (a.numericValue ?? -Infinity) ||
        a.index - b.index,
    )
  }
  return view.sort === 'severity' ? picked.sort(bySeverity) : picked
}

/**
 * 协调活动行与已清除行的迟滞保持状态。
 * @param prev 上一轮迟滞记录列表
 * @param activeKeys 当前命中的行键列表
 * @param nowMs 当前 UTC 毫秒时间戳
 * @param holdMs 迟滞保持毫秒数
 */
export function reconcileHold(
  prev: readonly HoldEntry[],
  activeKeys: readonly string[],
  nowMs: number,
  holdMs: number,
): HoldResult {
  const before = new Map(prev.map((entry) => [entry.key, entry]))
  const active = new Set(activeKeys)
  const entries: HoldEntry[] = activeKeys.map((key) => ({
    key,
    since: before.get(key)?.since ?? nowMs,
    active: true,
    clearedAt: null,
  }))
  let earliest = Number.POSITIVE_INFINITY
  for (const entry of prev) {
    if (holdMs <= 0 || active.has(entry.key)) continue
    const clearedAt = entry.clearedAt ?? nowMs
    const due = clearedAt + holdMs
    if (due <= nowMs) continue
    entries.push({
      key: entry.key,
      since: entry.since,
      active: false,
      clearedAt,
    })
    earliest = Math.min(earliest, due)
  }
  const wake = earliest === Number.POSITIVE_INFINITY ? null : earliest - nowMs
  return { entries, nextWakeMs: wake }
}

/** 创建可显式释放的迟滞状态存储器。 */
export function createHoldStore(): HoldStore {
  let entries: HoldEntry[] = []
  return {
    /**
     * 协调当前活动行键并更新内部迟滞记录。
     * @param activeKeys 当前命中的行键列表
     * @param nowMs 当前 UTC 毫秒时间戳
     * @param holdMs 迟滞保持毫秒数
     */
    reconcile(activeKeys, nowMs, holdMs) {
      const result = reconcileHold(entries, activeKeys, nowMs, holdMs)
      entries = result.entries
      return result
    },
    /** 清空内部保存的迟滞记录。 */
    dispose() {
      entries = []
    },
  }
}

/**
 * 将迟滞记录列表转换为行键到起始时刻的映射。
 * @param entries 迟滞记录列表
 */
export function sinceMap(
  entries: readonly HoldEntry[],
): Record<string, number> {
  const map: Record<string, number> = {}
  for (const entry of entries) map[entry.key] = entry.since
  return map
}

/**
 * 统计当前未取得正常主读数的行数。
 * @param rows 全量行视图
 */
export function countMissing(rows: readonly ListRow[]): number {
  return rows.filter((row) => row.value.state !== 'ok').length
}

/**
 * 计算空态展示文案，有可见行时返回空串。
 * @param input 配置、全量行与当前可见行数
 */
export function readEmptyNote(input: ListEmptyInput): string {
  if (input.shown > 0) return ''
  if (input.rows.length === 0) {
    return pickText(input.config.noRowsText, '暂无数据')
  }
  const missing = countMissing(input.rows)
  if (missing > 0) return `${missing} 个点位无数据`
  return pickText(input.config.calmText, '无活动告警')
}

/**
 * 生成绑点面板展示的行标题与标识映射。
 * @param items 归一化行配置列表
 */
export function listRowLabels(
  items: readonly ListItem[],
): Record<string, { title: string; id: string }> {
  const labels: Record<string, { title: string; id: string }> = {}
  items.forEach((item, index) => {
    labels[listFieldKey(index, 'value')] = {
      title: displayLabel(item, index),
      id: item.emitValue,
    }
  })
  return labels
}

/**
 * 返回数组绑定槽应包含的行数映射。
 * @param items 归一化行配置列表
 */
export function listRowCounts(
  items: readonly ListItem[],
): Record<string, number> {
  return { [LIST_SLOT_KEY]: items.length }
}
