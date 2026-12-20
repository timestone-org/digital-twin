/** @fileoverview 采集数据来源（实时快照 / 归档历史）表单校验、点位键生成与引用检查。 */
import type {
  CollectPoint,
  ReportBody,
  ReportDocument,
  ReportMetric,
} from '@dt/contracts'

/** 采集数据来源配置项类型。 */
export type CollectSource = NonNullable<ReportBody['collect_sources']>[number]
/** 采集来源中的单个点位配置项类型。 */
export type CollectPointItem = CollectSource['points'][number]

export const MAX_COLLECT_SOURCES = 20 // 单份模板允许的采集来源上限
export const MAX_COLLECT_POINTS = 50 // 单个采集来源允许选择的点位上限

// 采集来源模式选项
export const COLLECT_MODES = [
  { value: 'archive', label: '归档历史（按报告期生成趋势图/汇总表）' },
  { value: 'live', label: '实时快照（取当前最新采集值）' },
] as const

// 采集归档时间分桶选项
export const COLLECT_BUCKETS = [
  { value: 'hour', label: '按小时聚合（推荐日报/月报）' },
  { value: 'day', label: '按天聚合（推荐月报/季报）' },
  { value: 'minute', label: '按分钟聚合（高密度曲线）' },
  { value: 'month', label: '按月聚合（推荐年报）' },
  { value: 'raw', label: '原始归档点（不聚合）' },
] as const

// 采集聚合方式选项
export const COLLECT_AGGS = [
  { value: 'avg', label: '平均值' },
  { value: 'sum', label: '合计' },
  { value: 'max', label: '最大值' },
  { value: 'min', label: '最小值' },
  { value: 'last', label: '末值' },
  { value: 'first', label: '首值' },
  { value: 'count', label: '条数' },
  { value: 'delta', label: '期末减期初' },
] as const

const CODE_RE = /^[A-Za-z_][A-Za-z0-9_]*$/u // 来源与字段编码格式正则
const WINDOW_RE = /^\d+(?:m|h|d|w|mo|y)$/u // 取数窗口格式正则

/**
 * 判断取值是否为普通对象记录。
 * @param value 待判断取值
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 构造空白采集数据来源。 */
export function emptyCollectSource(): CollectSource {
  return {
    code: '',
    name: '',
    mode: 'archive',
    points: [],
    bucket: 'hour',
    agg: 'avg',
    offset: 0,
    window: null,
  }
}

/**
 * 从采集点位生成合法且不冲突的字段编码。
 * @param point 选中的采集点位
 * @param existing 已有字段编码集合
 */
export function collectPointKeyFrom(
  point: Pick<CollectPoint, 'code'>,
  existing: ReadonlySet<string>,
): string {
  const cleaned = point.code.replace(/[^A-Za-z0-9_]/g, '_')
  const base = /^[A-Za-z_]/u.test(cleaned) ? cleaned : `p_${cleaned || 'val'}`
  const trimmed = base.slice(0, 56)
  if (!existing.has(trimmed)) return trimmed
  for (let i = 2; i < 999; i += 1) {
    const candidate = `${trimmed}_${i}`.slice(0, 64)
    if (!existing.has(candidate)) return candidate
  }
  return `${trimmed}_${existing.size + 1}`.slice(0, 64)
}

/**
 * 校验采集来源中的点位列表及编码唯一性。
 * @param points 待校验点位配置列表
 */
function validateCollectPoints(points: CollectSource['points']): void {
  if (!points.length || points.length > MAX_COLLECT_POINTS) {
    throw new Error(`请至少选择 1 个采集点位（最多 ${MAX_COLLECT_POINTS} 个）`)
  }
  const keys = new Set<string>()
  for (const pt of points) {
    if (!CODE_RE.test(pt.key) || pt.key.length > 64 || keys.has(pt.key)) {
      throw new Error(`点位字段编码「${pt.key}」不合法或重复`)
    }
    if (!pt.name.trim() || !pt.node_key.trim()) {
      throw new Error('每个采集点位必须有展示名称和点位键')
    }
    keys.add(pt.key)
  }
}

/**
 * 校验采集数据来源；非法时抛出中文说明。
 * @param source 待校验采集来源
 */
export function validateCollectSource(source: CollectSource): void {
  if (!CODE_RE.test(source.code) || source.code.length > 60) {
    throw new Error(
      '来源编码须以英文字母或下划线开头，仅含字母、数字、下划线，最多 60 字符',
    )
  }
  if (!source.name.trim()) throw new Error('请填写来源名称')
  const offset = source.offset ?? 0
  if (!Number.isInteger(offset) || Math.abs(offset) > 120) {
    throw new Error('报告期偏移须为 -120 到 120 的整数')
  }
  const win = source.window?.trim() ?? ''
  if (win && !WINDOW_RE.test(win)) {
    throw new Error('取数窗口格式须如 24h、7d、12mo、1y')
  }
  validateCollectPoints(source.points)
}

/**
 * 判断采集来源是否仍被指标或正文引用。
 * @param document 模板正文
 * @param metrics 指标清单
 * @param code 采集来源编码
 */
export function collectSourceIsUsed(
  document: ReportDocument,
  metrics: readonly ReportMetric[],
  code: string,
): boolean {
  const table = `collect:${code}`
  if (metrics.some((metric) => metric.table === table)) return true
  /**
   * 递归检查值树中是否引用了目标来源表名。
   * @param value 待检查节点或属性值
   */
  function uses(value: unknown): boolean {
    if (Array.isArray(value)) return value.some((item: unknown) => uses(item))
    if (!isObject(value)) return false
    return value['table'] === table || Object.values(value).some(uses)
  }
  return uses(document)
}

const MAX_METRIC_NAME = 64 // 自动生成指标名称的最大长度

/**
 * 为采集来源里尚未建指标的点位批量生成报告指标。
 * @param source 采集数据来源
 * @param metrics 已有指标清单
 */
export function metricsForCollectSource(
  source: CollectSource,
  metrics: readonly ReportMetric[],
): ReportMetric[] {
  const table = `collect:${source.code}`
  const names = new Set(metrics.map((metric) => metric.name))
  const created: ReportMetric[] = []
  const isLive = source.mode === 'live'
  for (const pt of source.points) {
    if (metrics.some((item) => item.table === table && item.key === pt.key))
      continue
    const name = `${source.name}_${pt.name}`
      .replace(/[{}]/gu, '')
      .slice(0, MAX_METRIC_NAME)
    if (!name || names.has(name)) continue
    names.add(name)
    created.push({
      name,
      table,
      key: pt.key,
      mode: isLive ? 'latest' : 'window_agg',
      agg: isLive ? 'last' : (source.agg ?? 'avg'),
      offset: 0,
      unit: pt.unit ?? null,
    })
  }
  return created
}
