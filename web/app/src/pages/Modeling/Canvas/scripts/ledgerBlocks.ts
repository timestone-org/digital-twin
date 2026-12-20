/** @fileoverview 报告账本块的数据解析、分组与汇总文案生成。 */
import { notesOf } from './blockNotes'
import { grouped, niceNumber, percentText } from './numbers'
import type { CellChange, ColumnChange, RowCounts } from './reportBlocks'
import { recordOf } from './reportBlocks'

/** 通用账本条目记录。 */
type Item = Record<string, unknown>

// 各账本区块的默认展示数量上限
export const LEDGER_LIMITS = {
  funnel: 6,
  blame: 12,
  names: 60,
  dtypes: 12,
  cells: 12,
  samples: 3,
} as const

/** 漏斗单级数据。 */
export interface FunnelStage {
  readonly name: string
  readonly value: number | null
  readonly unit: string
  readonly note: string
}

/** 同一单位下的漏斗阶段分组。 */
export interface FunnelGroup {
  readonly unit: string
  readonly stages: readonly FunnelStage[]
}

/** 按列归因统计项。 */
export interface BlameItem {
  readonly key: string
  readonly count: number
  readonly ratio: number | null
}

/** 单列数据类型变更对照。 */
export interface DtypeChange {
  readonly key: string
  readonly before: string
  readonly after: string
  /** 格式化后的类型变化文本。 */
  readonly cast: string
}

/** 报告块包含的提示与告警文案。 */
export interface BlockNotices {
  readonly notes: readonly string[]
  readonly alerts: readonly string[]
}

/**
 * 将未知值归一化为字符串。
 * @param value 原始值
 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 将未知值归一化为有限数值或空。
 * @param value 原始值
 */
function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 从块载荷提取提示与告警列表。
 * @param payload 块载荷数据
 */
export function noticesOf(payload: Item): BlockNotices {
  const all = notesOf(payload)
  return {
    notes: all.filter((one) => one.level === 'hint').map((one) => one.text),
    alerts: all.filter((one) => one.level === 'alert').map((one) => one.text),
  }
}

/**
 * 读取步骤降级原因文案；未降级时返回空串。
 * @param payload 块载荷数据
 */
export function degradedReasonOf(payload: Item): string {
  return payload['degraded'] === true ? asText(payload['degraded_reason']) : ''
}

/**
 * 解析有效的漏斗阶段列表。
 * @param funnel 原始漏斗项列表
 */
export function stagesOf(funnel: readonly Item[]): FunnelStage[] {
  const kept: FunnelStage[] = []
  for (const item of funnel) {
    const one = recordOf(item)
    const name = asText(one['name'])
    if (name === '') continue
    kept.push({
      name,
      value: asNumber(one['value']),
      unit: asText(one['unit']),
      note: asText(one['note']),
    })
  }
  return kept
}

/**
 * 按单位对漏斗阶段分组并保持首次出现顺序。
 * @param stages 漏斗阶段列表
 */
export function groupStages(stages: readonly FunnelStage[]): FunnelGroup[] {
  const seats = new Map<string, FunnelStage[]>()
  for (const stage of stages) {
    const found = seats.get(stage.unit)
    if (found) found.push(stage)
    else seats.set(stage.unit, [stage])
  }
  return [...seats].map(([unit, group]) => ({ unit, stages: group }))
}

/**
 * 解析有效的按列归因统计项。
 * @param byColumn 原始列归因列表
 */
export function blameOf(byColumn: readonly Item[]): BlameItem[] {
  const kept: BlameItem[] = []
  for (const item of byColumn) {
    const one = recordOf(item)
    const key = asText(one['key'])
    if (key === '') continue
    kept.push({
      key,
      count: asNumber(one['count']) ?? 0,
      ratio: asNumber(one['ratio']),
    })
  }
  return kept
}

/**
 * 解析完整的数据类型变更对照列表。
 * @param dtypeBefore 原始类型变更列表
 */
export function dtypesOf(dtypeBefore: readonly Item[]): DtypeChange[] {
  const kept: DtypeChange[] = []
  for (const item of dtypeBefore) {
    const one = recordOf(item)
    const key = asText(one['key'])
    const before = asText(one['before'])
    const after = asText(one['after'])
    if (key === '' || before === '' || after === '') continue
    kept.push({ key, before, after, cast: `${before} → ${after}` })
  }
  return kept
}

/**
 * 计算部分占整体的百分比；整体非正时返回空。
 * @param part 部分数值
 * @param whole 整体数值
 */
function share(part: number, whole: number): number | null {
  return whole > 0 ? (part / whole) * 100 : null
}

/**
 * 生成带括号的占比文案。
 * @param part 部分数值
 * @param whole 整体数值
 */
function shareTail(part: number, whole: number): string {
  const found = share(part, whole)
  return found === null ? '' : `（${percentText(found)}）`
}

/**
 * 生成行数变化描述。
 * @param counts 行数统计
 */
function movedText(counts: RowCounts): string {
  if (counts.dropped > 0) {
    const tail = shareTail(counts.dropped, counts.before)
    return `丢了 ${grouped(counts.dropped)} 行${tail}`
  }
  return counts.before === counts.after
    ? '一行都没丢'
    : '行数变了，但这一步没有丢行'
}

/**
 * 生成因空值丢行的补充说明。
 * @param counts 行数统计
 */
function blankText(counts: RowCounts): string {
  if (counts.droppedBlank <= 0) return ''
  const tail = shareTail(counts.droppedBlank, counts.dropped)
  return `其中 ${grouped(counts.droppedBlank)} 行是因为有空值${tail}`
}

/**
 * 生成首列归因说明文案。
 * @param counts 行数统计
 * @param blame 按列归因列表
 */
function blameText(counts: RowCounts, blame: readonly BlameItem[]): string {
  const [top] = blame
  if (top === undefined) return ''
  const head = `按列看最多的是「${top.key}」：${grouped(top.count)} 行`
  if (counts.dropped <= 0) return head
  const found = share(top.count, counts.dropped)
  return found === null ? head : `${head}，占丢掉那些行的 ${percentText(found)}`
}

/**
 * 生成行变更汇总文案。
 * @param counts 行数统计
 * @param blame 按列归因列表
 */
export function rowsSummary(
  counts: RowCounts,
  blame: readonly BlameItem[],
): string {
  const head = `${grouped(counts.before)} 行 → ${grouped(counts.after)} 行`
  const rest = [movedText(counts), blankText(counts), blameText(counts, blame)]
  return [head, ...rest.filter((text) => text !== '')].join('，')
}

/** 配置比例与实际比例对照数据。 */
export interface RatioPair {
  readonly configured: string
  readonly actual: string
  /** 配置比例与实际比例是否同时存在且不一致。 */
  readonly isApart: boolean
}

/**
 * 提取配置比例与实际比例对照；两者均缺失时返回空。
 * @param counts 行数统计
 */
export function ratioPairOf(counts: RowCounts): RatioPair | null {
  const { ratioConfigured: configured, ratioActual: actual } = counts
  if (configured === null && actual === null) return null
  return {
    configured: configured === null ? '—' : percentText(configured * 100),
    actual: actual === null ? '—' : percentText(actual * 100),
    isApart: configured !== null && actual !== null && configured !== actual,
  }
}

/**
 * 生成列变更汇总文案。
 * @param change 列变更统计
 * @param dtypes 类型变更明细列表
 */
export function columnsSummary(
  change: ColumnChange,
  dtypes: readonly DtypeChange[],
): string {
  const head = `这一步之后一共 ${grouped(change.kept)} 列`
  const moved: string[] = []
  if ((change.addedTotal ?? change.added.length) > 0)
    moved.push(
      `新增 ${columnCountText(change.addedTotal, change.added.length, LEDGER_LIMITS.names)} 列`,
    )
  if ((change.removedTotal ?? change.removed.length) > 0)
    moved.push(
      `移除 ${columnCountText(change.removedTotal, change.removed.length, LEDGER_LIMITS.names)} 列`,
    )
  if ((change.dtypeBeforeTotal ?? dtypes.length) > 0)
    moved.push(
      `${columnCountText(change.dtypeBeforeTotal, dtypes.length, LEDGER_LIMITS.dtypes)} 列换了类型`,
    )
  return moved.length === 0
    ? `${head}：这一步一列都没动`
    : `${head}：${moved.join('、')}`
}

/**
 * 格式化列数量文案，未知总数且达上限时显示下界。
 * @param total 原始总数
 * @param shown 展示条数
 * @param limit 展示上限
 */
export function columnCountText(
  total: number | null,
  shown: number,
  limit: number,
): string {
  return total === null && shown >= limit
    ? `至少 ${grouped(shown)}`
    : grouped(total ?? shown)
}

/**
 * 生成列名单截断说明文案；未截断时返回空串。
 * @param total 原始总数
 * @param shown 展示条数
 * @param limit 展示上限
 */
export function columnListCut(
  total: number | null,
  shown: number,
  limit: number,
): string {
  if (total !== null)
    return total > shown
      ? `共 ${grouped(total)} 列，已展示前 ${grouped(shown)} 列，另 ${grouped(total - shown)} 列未展示。`
      : ''
  return shown >= limit
    ? `名单已到上限 ${grouped(limit)} 列，原始总数未记录，可能还有未展示的列。`
    : ''
}

/**
 * 生成单元格修改汇总文案。
 * @param cells 列级单元格修改列表
 */
export function cellsSummary(cells: readonly CellChange[]): string {
  if (cells.length === 0) return '一个格子都没有被改，行数也没变'
  const total = cells.reduce((sum, item) => sum + item.changed, 0)
  const top = [...cells].sort((one, two) => two.changed - one.changed)[0]
  const scope =
    cells.length >= LEDGER_LIMITS.cells
      ? `已展示的 ${cells.length} 列合计改了`
      : `${cells.length} 列上一共改了`
  const head = `${scope} ${grouped(total)} 个格子，行数一行都没变`
  return top === undefined
    ? head
    : `${head}；最多的是「${top.key}」：${grouped(top.changed)} 格`
}

/**
 * 为名称列表生成稳定唯一的键。
 * @param names 名称列表
 */
export function keyedNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((name) => {
    const times = (seen.get(name) ?? 0) + 1
    seen.set(name, times)
    return times > 1 ? `${name}·${times}` : name
  })
}

/**
 * 格式化数值取值区间文案。
 * @param low 下界
 * @param high 上界
 */
export function rangeText(low: number | null, high: number | null): string {
  if (low === null && high === null) return '非数值列无取值区间'
  return `${niceNumber(low)} ~ ${niceNumber(high)}`
}

/**
 * 格式化原值样例文本。
 * @param value 样例值
 */
export function sampleText(value: string | number | null): string {
  if (value === null) return '（空）'
  return typeof value === 'number' ? niceNumber(value) : value
}
