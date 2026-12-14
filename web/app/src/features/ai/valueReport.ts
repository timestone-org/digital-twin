/**
 * @fileoverview `dashboard.read_values` 的取值形状（docs/AI_ASSISTANT_DESIGN.md §4.2）：
 * 一批行 + 画布用的那份快照缓存 → 每一行此刻是什么读数。
 *
 * ⚠ 读的必须是**画布渲染同一个取数源**（`usePointSamples` 那一份），不另发请求：
 * 另发一次会出现「助手说有值、画面上是占位符」。
 * ⚠ `waiting` 与 `unavailable` **必须分开**：合成一档的话，「刚保存还没到下一拍」
 * 会被模型读成「这个点位是坏的」，然后它去把绑定改掉。
 */
import {
  bindingDisplayValue,
  resolveBindingSpec,
  type BindingSlot,
} from '@dt/runtime'
import type {
  BindingSpec,
  BindingView,
  PointQuality,
  PointReadingSample,
} from '@dt/contracts'

import type { ReadPointSample } from '@/runtime/bindingReader'
import { matchesRow, type BindingRowInput } from './bindingReport'
import {
  bindingReportQuery,
  type BindingReportQuery,
} from './bindingReportQuery'

/** 一份取值报告最多列几条。整屏几千条时，列到第 200 条也没人读得完。 */
const MAX_ITEMS = 200

/**
 * 一行此刻的取数结论。
 * `has_value` 有值、`waiting` 尚未收到样本、`unavailable` 取不到、
 * `unbound` 压根没配来源。
 */
export const VALUE_STATUSES = [
  'has_value',
  'uncertain',
  'empty',
  'waiting',
  'unavailable',
  'unbound',
] as const

export type ValueStatus = (typeof VALUE_STATUSES)[number]

/** 报告里的一条。 */
export interface SeriesSummary {
  point_count: number
  from: string | null
  to: string | null
  is_truncated: boolean
  truncated_side: string | null
  is_stale: boolean
}

export interface ValueReportItem {
  node_id?: string
  series?: SeriesSummary

  field_key: string
  /** 这一行喂谁；没有名字时是空串。 */
  entity: string
  node_key: string | null
  source_kind: string | null
  value: unknown
  raw_value?: unknown
  is_stale?: boolean
  quality?: PointQuality
  /** 采样时刻，UTC RFC3339；没有读数时为 null。 */
  at: string | null
  status: ValueStatus
  /**
   * 这一档为什么是这一档，给模型看。
   * ⚠ 没有它的话，画布本来就不展开的序列类绑定（点位历史 / 台账）会被读成
   * 「这个点位坏了」，模型接着就去把一条好好的绑定改掉。
   */
  note: string
}

/** 一次取值报告。 */
export interface ValueReport {
  total: number
  offset: number
  limit: number
  returned: number
  has_more: boolean
  next_offset: number | null
  items: ValueReportItem[]
  /** 一条来源都没配的行数。 */
  unbound_count: number
  is_truncated: boolean
}

/**
 * 一行连着它此刻接的那条绑定。
 * ⚠ 成对进来而不是「行表 + 绑定表」两张：整屏读数时十块卡片上的
 * `itemValues[0].value` 是同一个 fieldKey，按 fieldKey 建一张表会让后一块的
 * 绑定盖掉前一块的——每一行都读得出值，读的却是别人的点位。
 */
export interface ValueRow {
  spec?: BindingSpec
  nodeId?: string
  row: BindingRowInput
  /** 这一行接的绑定；没接给 null。 */
  binding: BindingView | null
}

export interface ValueReportInput {
  query?: BindingReportQuery
  rows: readonly ValueRow[]
  /** 画布那份快照缓存的查询函数。 */
  read: ReadPointSample
  readSeries?: (
    binding: BindingView,
    nodeId: string | undefined,
  ) => BindingSlot | undefined
  /** 最多列几条；不给用 200。 */
  maxItems?: number
}

/** 序列类来源在画布上本来就不展开，不是坏了。 */
const SERIES_NOTE = '当前工作面未提供历史序列快照，无法验收'
const NO_POINT_NOTE = '实时绑定尚未选择点位'
const NO_SOURCE_NOTE = '当前数据行尚未配置来源'
const NO_CONSTANT_NOTE = '常量绑定没有值'
const WAITING_NOTE = '尚未收到样本，订阅和实时读数尚未验证'

/** 一条绑定此刻的结论，不含 `field_key` 与 `entity` 那两格。 */
type Reading = Pick<
  ValueReportItem,
  | 'value'
  | 'raw_value'
  | 'quality'
  | 'is_stale'
  | 'at'
  | 'status'
  | 'note'
  | 'series'
>

const UNBOUND: Reading = {
  value: null,
  at: null,
  status: 'unbound',
  note: NO_SOURCE_NOTE,
}

/** 采样时刻 → RFC3339。 */
function atOf(timestampMs: number): string {
  return new Date(timestampMs).toISOString()
}

const QUALITY_NOTE: Record<PointQuality, string> = {
  good: '',
  bad: '点位读数质量不可用',
  uncertain: '点位读数质量存疑',
}

function readingStatus(sample: PointReadingSample): ValueStatus {
  if (sample.quality === 'bad') return 'unavailable'
  if (sample.quality === 'uncertain') return 'uncertain'
  return sample.value == null ? 'empty' : 'has_value'
}

/** 实时点位这一档。 */
function pointReading(nodeKey: string, read: ReadPointSample): Reading {
  const sample = read(nodeKey)
  if (sample === undefined) {
    return { value: null, at: null, status: 'waiting', note: WAITING_NOTE }
  }
  if (sample.state === 'error') {
    return {
      value: null,
      at: null,
      status: 'unavailable',
      note: sample.errorMessage,
    }
  }
  const stale = sample.state === 'stale' || sample.quality === 'uncertain'
  const reason = [sample.errorMessage, QUALITY_NOTE[sample.quality]]
    .filter(Boolean)
    .join('。')
  return {
    value: sample.quality === 'bad' ? null : sample.value,
    raw_value: sample.value,
    quality: sample.quality,
    at: atOf(sample.timestampMs),
    status: readingStatus(sample),
    ...(stale ? { is_stale: true } : {}),
    note: reason || (stale ? '点位读数为最后已知值' : ''),
  }
}

/**
 * 一条绑定此刻是什么读数。
 * ⚠ `0` / `false` / `''` 都是合法常量，不许按真假判——按真假判会让一屏
 * 「常量 0」全部报成没配过。
 */
function readingOf(binding: BindingView, read: ReadPointSample): Reading {
  const kind = binding.sourceKind
  if (kind === 'opcua') {
    if (binding.nodeKey === null) {
      return { ...UNBOUND, note: NO_POINT_NOTE }
    }
    return pointReading(binding.nodeKey, read)
  }
  if (kind === 'static') {
    const value = binding.staticValueJson
    if (value === null || value === undefined) {
      return {
        value: null,
        at: null,
        status: 'unbound',
        note: NO_CONSTANT_NOTE,
      }
    }
    return { value, at: null, status: 'has_value', note: '' }
  }
  // 派生与两种序列类都取不到同步值：说清楚是哪一种，不留白
  return {
    value: null,
    at: null,
    status: 'unavailable',
    note: kind === 'computed' ? '派生值由渲染层就地算' : SERIES_NOTE,
  }
}

/**
 * 一处的行表配上它自己那份绑定。
 * @param rows 这一处的行
 * @param bindings 这一处的绑定
 */
export function pairRows(
  rows: readonly BindingRowInput[],
  bindings: readonly BindingView[],
  specs: readonly BindingSpec[] = [],
): ValueRow[] {
  const bound = new Map(bindings.map((one) => [one.fieldKey, one]))
  return rows.map((row) => {
    const spec = resolveBindingSpec(specs, row.fieldKey)
    return {
      row,
      binding: bound.get(row.fieldKey) ?? null,
      ...(spec === undefined ? {} : { spec }),
    }
  })
}

function renderedReading(
  one: ValueRow,
  input: ValueReportInput,
): Reading & { raw_value: unknown } {
  const { binding, nodeId, spec } = one
  const reading =
    binding === null
      ? UNBOUND
      : (binding.sourceKind === 'archive' ||
            binding.sourceKind === 'dataset') &&
          input.readSeries !== undefined
        ? seriesReading(input.readSeries(binding, nodeId))
        : readingOf(binding, input.read)
  return {
    ...reading,
    raw_value: reading.raw_value ?? reading.value,
    value:
      binding === null
        ? reading.value
        : bindingDisplayValue(reading.value, binding, spec),
  }
}

/**
 * 把一批行读成一份取值报告。
 * @param input 要报的行、画布那份快照缓存、条数上限
 */
export function valueReport(input: ValueReportInput): ValueReport {
  const query = input.query ?? {
    ...bindingReportQuery({}),
    limit: input.maxItems ?? MAX_ITEMS,
  }
  const wanted = input.rows.filter((one) => matchesRow(one.row, query))
  const kept = wanted.slice(query.offset, query.offset + query.limit)
  const items = kept.map((one) => ({
    ...itemIdentity(one),
    ...renderedReading(one, input),
  }))
  if (input.query !== undefined) fitReadWindow(items)
  const nextOffset = query.offset + items.length
  const hasMore = nextOffset < wanted.length
  return {
    total: wanted.length,
    offset: query.offset,
    limit: query.limit,
    returned: items.length,
    has_more: hasMore,
    next_offset: hasMore ? nextOffset : null,
    items,
    unbound_count: items.filter((one) => one.status === 'unbound').length,
    is_truncated: hasMore,
  }
}

function fitReadWindow(items: ValueReportItem[]): void {
  while (items.length > 1 && JSON.stringify(items).length > 11_000) items.pop()
  if (JSON.stringify(items).length > 11_000)
    throw new Error('单条读数超过读取预算，请在绑定面板核对该字段')
}

export type ToolValueReport = Pick<
  ValueReport,
  'items' | 'unbound_count' | 'is_truncated'
>

/** 新服务在协商成功后传入窗口，未传窗口的旧服务沿用原有的200行形状。 */
export function toolValueReport(
  args: Record<string, unknown>,
  input: ValueReportInput,
): ToolValueReport {
  if (
    ['offset', 'limit', 'slot_key', 'entity_id', 'keyword'].some(
      (key) => args[key] !== undefined,
    )
  )
    return valueReport({ ...input, query: bindingReportQuery(args) })
  const legacy = valueReport(input)
  return {
    items: legacy.items.map(legacyValueItem),
    unbound_count: legacy.unbound_count,
    is_truncated: legacy.is_truncated,
  }
}

function legacyValueItem(item: ValueReportItem): ValueReportItem {
  const result = { ...item }
  delete result.raw_value
  delete result.quality
  if (result.status === 'uncertain') result.status = 'has_value'
  return result
}

function itemIdentity({ row, binding, nodeId }: ValueRow) {
  return {
    ...(nodeId === undefined ? {} : { node_id: nodeId }),
    field_key: row.fieldKey,
    entity: row.label,
    node_key: binding?.nodeKey ?? null,
    source_kind: binding?.sourceKind ?? null,
  }
}

/** 与画布相同的序列状态；空窗口不是请求失败。 */
function seriesReading(slot: BindingSlot | undefined): Reading {
  if (slot === undefined)
    return {
      value: null,
      at: null,
      status: 'unavailable',
      note: '该节点尚无可验收的渲染序列；请显示模块后重读',
    }
  if (slot.state === 'pending')
    return {
      value: null,
      at: null,
      status: 'waiting',
      note: '历史序列正在取数，请稍后重读',
    }
  if (slot.state === 'error')
    return { value: null, at: null, status: 'unavailable', note: slot.message }
  const points = slot.points ?? []
  const last = points.at(-1)
  return {
    value: slot.value,
    at: last === undefined ? null : atOf(last.t),
    status: points.length === 0 ? 'empty' : 'has_value',
    note:
      points.length === 0
        ? '取数成功，但该时间窗口内没有数据'
        : '已核对画布实际使用的历史序列',
    series: summaryOf(slot),
  }
}

function summaryOf(slot: Extract<BindingSlot, { state: 'ok' }>): SeriesSummary {
  const points = slot.points ?? []
  const first = points[0]
  const last = points.at(-1)
  return {
    point_count: points.length,
    from: first === undefined ? null : atOf(first.t),
    to: last === undefined ? null : atOf(last.t),
    is_truncated: slot.isTruncated ?? false,
    truncated_side: slot.truncatedSide ?? null,
    is_stale: slot.isStale ?? false,
  }
}
