/** @fileoverview 节点运行报告解析模块，定义各类报告块数据结构并提供容错读取函数。 */
import type { ReportZone } from './zones'
import { isReportZone } from './zones'

// 支持的报告块类型列表。
export const BLOCK_KINDS = [
  'rows',
  'columns',
  'cells',
  'fits',
  'bins',
  'axis',
  'breakdown',
  'structure',
] as const

/** 报告块类型联合。 */
export type BlockKind = (typeof BLOCK_KINDS)[number]

/**
 * 判断字符串是否为已知报告块类型。
 * @param value 待检查的类型字符串
 */
export function isBlockKind(value: string): value is BlockKind {
  return BLOCK_KINDS.some((kind) => kind === value)
}

// 数据截断或缺失原因类别列表。
export const TRUNCATION_KINDS = [
  'source',
  'budget',
  'upstream',
  'missing',
] as const

/** 数据截断或缺失原因类别联合类型。 */
export type TruncationKind = (typeof TRUNCATION_KINDS)[number]

const FALLBACK_ZONE: ReportZone = 'step' // 未知分区时的默认归属分区

/** 通用键值记录类型。 */
type Item = Record<string, unknown>

/** 节点报告中的单个展示块。 */
export interface ReportBlock {
  /** 报告块类型名称。 */
  kind: string
  zone: ReportZone
  /** 关联输出端口名；节点级块为空串。 */
  port: string
  title: string
  tier: number
  /** 是否为当前步骤主体图；未标记时为 null。 */
  isPrimary: boolean | null
  payload: Item
}

/** 解析后的节点报告内容。 */
export interface NodeReport {
  blocks: ReportBlock[]
  /** 因预算受限而省略的报告块标题列表。 */
  dropped: string[]
  note: string
}

/**
 * 判断未知值是否为普通键值对象。
 * @param value 待检查的值
 */
function isRecord(value: unknown): value is Item {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 将未知值规范化为键值对象，无效时返回空对象。
 * @param value 待转换的原始值
 */
export function recordOf(value: unknown): Item {
  return isRecord(value) ? value : {}
}

/**
 * 将未知值规范化为数组。
 * @param value 待转换的原始值
 */
function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 将未知值规范化为字符串。
 * @param value 待转换的原始值
 */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 将未知值规范化为有限数值，无效时返回 null。
 * @param value 待转换的原始值
 */
function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 将未知值规范化为计数值，无效时返回 0。
 * @param value 待转换的原始值
 */
function asCount(value: unknown): number {
  return asNumber(value) ?? 0
}

/**
 * 将未知值规范化为可空布尔值。
 * @param value 待转换的原始值
 */
function asFlag(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/**
 * 将未知数组规范化为字符串数组。
 * @param value 待转换的原始值
 */
function asTexts(value: unknown): string[] {
  return asList(value).map((item) => asText(item))
}

/**
 * 将未知数组规范化为记录对象数组。
 * @param value 待转换的原始值
 */
function asItems(value: unknown): Item[] {
  return asList(value).map((item) => recordOf(item))
}

/**
 * 从未知数组中提取全部有效有限数值。
 * @param value 待转换的原始值
 */
function asNumbers(value: unknown): number[] {
  const kept: number[] = []
  for (const item of asList(value)) {
    const number = asNumber(item)
    if (number !== null) kept.push(number)
  }
  return kept
}

/**
 * 解析节点完整报告对象。
 * @param raw 原始报告对象
 */
export function reportOf(raw: Item | null | undefined): NodeReport {
  const source = recordOf(raw)
  return {
    blocks: asList(source['blocks']).map((item) => blockOf(item)),
    dropped: asTexts(source['dropped']),
    note: asText(source['note']),
  }
}

/**
 * 解析单个报告块对象。
 * @param raw 原始报告块数据
 */
function blockOf(raw: unknown): ReportBlock {
  const item = recordOf(raw)
  const zone = asText(item['zone'])
  const payload = recordOf(item['payload'])
  return {
    kind: asText(item['kind']),
    zone: isReportZone(zone) ? zone : FALLBACK_ZONE,
    port: asText(item['port']),
    title: asText(item['title']),
    tier: asCount(item['tier']),
    isPrimary: asFlag(payload['is_primary']),
    payload,
  }
}

/** 行数变化统计模型。 */
export interface RowCounts {
  before: number
  after: number
  dropped: number
  droppedBlank: number
  /** 配置的目标比例；无比例参数时为 null。 */
  ratioConfigured: number | null
  /** 实际生效比例；无记录时为 null。 */
  ratioActual: number | null
  funnel: Item[]
  /** 截断前的漏斗阶段总数。 */
  funnelTotal: number
  byColumn: Item[]
}

/**
 * 解析行数变化报告块载荷。
 * @param payload 报告块载荷
 */
export function rowsOf(payload: Item): RowCounts {
  return {
    before: asCount(payload['before']),
    after: asCount(payload['after']),
    dropped: asCount(payload['dropped']),
    droppedBlank: asCount(payload['dropped_blank']),
    ratioConfigured: asNumber(payload['ratio_configured']),
    ratioActual: asNumber(payload['ratio_actual']),
    funnel: asItems(payload['funnel']),
    funnelTotal: asCount(payload['funnel_total']),
    byColumn: asItems(payload['by_column']),
  }
}

/** 列变化统计模型。 */
export interface ColumnChange {
  added: string[]
  addedTotal: number | null
  removed: string[]
  removedTotal: number | null
  kept: number
  dtypeBefore: Item[]
  dtypeBeforeTotal: number | null
  reason: string
}

/**
 * 解析非负整数列计数。
 * @param value 原始计数值
 */
function columnTotal(value: unknown): number | null {
  const count = asNumber(value)
  return count !== null && Number.isInteger(count) && count >= 0 ? count : null
}

/**
 * 解析列变化报告块载荷。
 * @param payload 报告块载荷
 */
export function columnsOf(payload: Item): ColumnChange {
  return {
    added: asTexts(payload['added']),
    addedTotal: columnTotal(payload['added_total']),
    removed: asTexts(payload['removed']),
    removedTotal: columnTotal(payload['removed_total']),
    kept: asCount(payload['kept']),
    dtypeBefore: asItems(payload['dtype_before']),
    dtypeBeforeTotal: columnTotal(payload['dtype_before_total']),
    reason: asText(payload['reason']),
  }
}

/** 单列单元格修改统计模型。 */
export interface CellChange {
  key: string
  changed: number
  low: number | null
  high: number | null
  /** 修改前的原值样例列表。 */
  samples: (string | number | null)[]
}

/**
 * 解析单元格改动报告块载荷。
 * @param payload 报告块载荷
 */
export function cellsOf(payload: Item): CellChange[] {
  return asItems(payload['by_column']).map((item) => ({
    key: asText(item['key']),
    changed: asCount(item['changed']),
    low: asNumber(item['low']),
    high: asNumber(item['high']),
    samples: asList(item['samples']).map((value) =>
      typeof value === 'string' ? value : asNumber(value),
    ),
  }))
}

/** 拟合摘要统计模型。 */
export interface FitSummary {
  method: string
  /** 参与拟合的训练行数。 */
  trainRows: number
  totalRows: number
  byColumn: Item[]
}

/**
 * 解析拟合摘要报告块载荷。
 * @param payload 报告块载荷
 */
export function fitsOf(payload: Item): FitSummary {
  return {
    method: asText(payload['method']),
    trainRows: asCount(payload['train_rows']),
    totalRows: asCount(payload['total_rows']),
    byColumn: asItems(payload['by_column']),
  }
}

/** 分布图参考线描述。 */
export interface BinMark {
  at: number
  label: string
  intent: string
}

/** 单列分布分桶与参考线描述。 */
export interface ColumnBins {
  key: string
  bins: number[]
  /** 柱标签列表；为空时表示连续区间分桶。 */
  labels: string[]
  /** 各桶被丢弃的行数列表。 */
  dropped: number[]
  marks: BinMark[]
  /** 轴外样本统计；不存在时为 null。 */
  offAxis: { label: string; count: number } | null
  /** 正态参考曲线参数；不存在时为 null。 */
  curve: { mean: number; sd: number } | null
}

/**
 * 解析分布分桶报告块载荷。
 * @param payload 报告块载荷
 */
export function binsOf(payload: Item): ColumnBins[] {
  return asItems(payload['by_column']).map((item) => ({
    key: asText(item['key']),
    bins: asNumbers(item['bins']),
    labels: asTexts(item['labels']),
    dropped: asNumbers(item['dropped']),
    marks: markOf(item['marks']),
    offAxis: offAxisOf(item['off_axis']),
    curve: curveOf(item['curve']),
  }))
}

/**
 * 解析正态参考曲线的均值与标准差参数。
 * @param raw 原始曲线参数对象
 */
function curveOf(raw: unknown): { mean: number; sd: number } | null {
  if (!isRecord(raw)) return null
  const mean = asNumber(raw['mean'])
  const sd = asNumber(raw['sd'])
  return mean === null || sd === null ? null : { mean, sd }
}

/**
 * 解析分布图参考线列表。
 * @param raw 原始参考线数组
 */
function markOf(raw: unknown): BinMark[] {
  const kept: BinMark[] = []
  for (const item of asItems(raw)) {
    const at = asNumber(item['at'])
    if (at === null) continue
    kept.push({
      at,
      label: asText(item['label']),
      intent: asText(item['intent']),
    })
  }
  return kept
}

/**
 * 解析轴外样本统计信息。
 * @param raw 原始轴外统计对象
 */
function offAxisOf(raw: unknown): { label: string; count: number } | null {
  if (!isRecord(raw)) return null
  return { label: asText(raw['label']), count: asCount(raw['count']) }
}

/** 时间轴报告块模型。 */
export interface TimeAxis {
  bucketMs: number | null
  /** 时区偏移分钟数。 */
  tzOffsetMinutes: number
  /** 实际取数起始时间（RFC3339 UTC）。 */
  actualSince: string | null
  actualUntil: string | null
  occupancy: number[]
  gaps: Item[]
  segments: Item[]
}

/**
 * 解析时间轴报告块载荷。
 * @param payload 报告块载荷
 */
export function axisOf(payload: Item): TimeAxis {
  const since = asText(payload['actual_since'])
  const until = asText(payload['actual_until'])
  return {
    bucketMs: asNumber(payload['bucket_ms']),
    tzOffsetMinutes: asCount(payload['tz_offset_minutes']),
    actualSince: since === '' ? null : since,
    actualUntil: until === '' ? null : until,
    occupancy: asNumbers(payload['occupancy']),
    gaps: asItems(payload['gaps']),
    segments: asItems(payload['segments']),
  }
}

/** 分解报告块中的单项数据。 */
export interface BreakdownItem {
  name: string
  /** 指标数值；无定义时为 null。 */
  value: number | null
  spread: number | null
}

/** 分解报告块统计模型。 */
export interface Breakdown {
  label: string
  unit: string
  /** 评分类别标识；为空时按中性显示。 */
  scoreKind: string
  baseline: number | null
  items: BreakdownItem[]
}

/**
 * 解析分解报告块载荷。
 * @param payload 报告块载荷
 */
export function breakdownOf(payload: Item): Breakdown {
  return {
    label: asText(payload['label']),
    unit: asText(payload['unit']),
    scoreKind: asText(payload['score_kind']),
    baseline: asNumber(payload['baseline']),
    items: asItems(payload['items']).map((item) => ({
      name: asText(item['name']) || asText(item['label']),
      value: asNumber(item['value']),
      spread: asNumber(item['spread']),
    })),
  }
}

/** 单个特征的部分依赖曲线数据。 */
export interface PdpCurve {
  key: string
  points: [number, number][]
}

/** 模型结构报告块模型。 */
export interface ModelStructure {
  importances: Item[]
  ranges: Item[]
  tree: Item | null
  pdp: PdpCurve[]
  loadings: number[][]
  explained: number[]
}

/**
 * 解析模型结构报告块载荷。
 * @param payload 报告块载荷
 */
export function structureOf(payload: Item): ModelStructure {
  return {
    importances: asItems(payload['importances']),
    ranges: asItems(payload['ranges']),
    tree: isRecord(payload['tree']) ? payload['tree'] : null,
    pdp: asItems(payload['pdp']).map((item) => ({
      key: asText(item['key']),
      points: pointsOf(item['points']),
    })),
    loadings: asList(payload['loadings']).map((row) => asNumbers(row)),
    explained: asNumbers(payload['explained']),
  }
}

/**
 * 从坐标对数组中提取有效的二维数值点。
 * @param raw 原始坐标点数组
 */
function pointsOf(raw: unknown): [number, number][] {
  const kept: [number, number][] = []
  for (const item of asList(raw)) {
    const pair = asList(item)
    const x = asNumber(pair[0])
    const y = asNumber(pair[1])
    if (x !== null && y !== null) kept.push([x, y])
  }
  return kept
}

// 概率评估曲线类型列表。
export const CURVE_KINDS = ['roc', 'pr', 'calibration', 'grid'] as const

/** 概率评估曲线类型联合。 */
export type CurveKind = (typeof CURVE_KINDS)[number]

// 各概率评估曲线的识别字段组合。
const CURVE_KEYS: readonly (readonly [CurveKind, readonly string[]])[] = [
  ['roc', ['fpr', 'tpr']],
  ['pr', ['recall', 'precision']],
  ['calibration', ['predicted', 'actual']],
  ['grid', ['tp', 'fn']],
]

/** 概率评估曲线单项数据模型。 */
export interface ProbabilityItem {
  name: string
  /** 判定阈值；无阈值锚点为 null。 */
  threshold: number | null
  fpr: number | null
  tpr: number | null
  recall: number | null
  precision: number | null
  predicted: number | null
  actual: number | null
  count: number | null
  /** 样本量是否稀疏。 */
  isSparse: boolean
  truePositive: number | null
  falsePositive: number | null
  trueNegative: number | null
  falseNegative: number | null
}

/**
 * 识别报告块载荷对应的概率评估曲线类型。
 * @param payload 报告块载荷
 */
export function curveKindOf(payload: Item): CurveKind | null {
  const [first] = asItems(payload['items'])
  if (first === undefined) return null
  for (const [kind, keys] of CURVE_KEYS) {
    if (keys.every((key) => key in first)) return kind
  }
  return null
}

/**
 * 解析概率评估曲线报告块中的条目列表。
 * @param payload 报告块载荷
 */
export function probabilityItemsOf(payload: Item): ProbabilityItem[] {
  return asItems(payload['items']).map((item) => ({
    name: asText(item['name']),
    threshold: asNumber(item['threshold']),
    fpr: asNumber(item['fpr']),
    tpr: asNumber(item['tpr']),
    recall: asNumber(item['recall']),
    precision: asNumber(item['precision']),
    predicted: asNumber(item['predicted']),
    actual: asNumber(item['actual']),
    count: asNumber(item['count']),
    isSparse: item['is_sparse'] === true,
    truePositive: asNumber(item['tp']),
    falsePositive: asNumber(item['fp']),
    trueNegative: asNumber(item['tn']),
    falseNegative: asNumber(item['fn']),
  }))
}
