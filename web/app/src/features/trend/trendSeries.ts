/**
 * @fileoverview 趋势图可绘制项筛选、序列选择管理、图表序列转换与截断提示纯函数。
 */
import type {
  DatasetColumn,
  DatasetSeriesPoint,
  HistoryPoint,
} from '@dt/contracts'
import type { DtChartPoint, DtChartSeries } from '@dt/ui'

export const MAX_TREND_SERIES = 8 // 单图最多同时绘制序列数

export const SEEDED_TREND_SERIES = 3 // 初始默认勾选序列数

/** 被截断的时间端方向。 */
export type TrendCutEnd = 'earlier' | 'later'

/** 趋势图可选序列项描述。 */
export interface TrendItem {
  sourceId?: string
  decimals?: number | undefined
  key: string
  label: string
  /** 量纲，同量纲共用一条 Y 轴。 */
  unit: string
  /** 是否支持绘制曲线。 */
  isDrawable: boolean
  /** 空档值允许结转的最大时长（毫秒），0 表示不结转。 */
  holdMs: number
}

/**
 * 筛选可用于绘制趋势曲线的数值列。
 * @param columns 台账全部列
 */
export function numericTrendColumns(
  columns: readonly DatasetColumn[],
): DatasetColumn[] {
  return columns.filter((column) => column.data_type === 'number')
}

/**
 * 将数值列转换为趋势图可勾选项。
 * @param columns 数值列集合
 */
export function columnTrendItems(
  columns: readonly DatasetColumn[],
): TrendItem[] {
  return columns.map((column) => ({
    key: column.key,
    label:
      column.unit === null ? column.name : `${column.name}（${column.unit}）`,
    ...(column.decimals == null ? {} : { decimals: column.decimals }),
    unit: column.unit ?? '',
    isDrawable: true,
    holdMs: 0,
  }))
}

/**
 * 生成默认勾选的前若干项键名列表。
 * @param items 全部可勾选项
 */
export function seedTrendSelection(items: readonly TrendItem[]): string[] {
  return items.slice(0, SEEDED_TREND_SERIES).map((item) => item.key)
}

/**
 * 切换指定项的勾选状态，新增时受最大序列数限制。
 * @param selected 当前已选键名
 * @param key 待切换项键名
 */
export function toggleTrendKey(
  selected: readonly string[],
  key: string,
): string[] {
  if (selected.includes(key)) return selected.filter((item) => item !== key)
  if (selected.length >= MAX_TREND_SERIES) return [...selected]
  return [...selected, key]
}

/**
 * 将原始读数转换为图表数值；无法识别时返回 null。
 * @param value 原始读数
 */
function toChartValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * 将已查询的台账序列转换为图表绘制系列。
 * @param fetched 已查询的序列数据
 * @param items 可勾选项列表
 * @param selected 当前勾选键名
 */
export function datasetChartSeries(
  fetched: Readonly<Record<string, readonly DatasetSeriesPoint[]>>,
  items: readonly TrendItem[],
  selected: readonly string[],
): DtChartSeries[] {
  const found: DtChartSeries[] = []
  for (const item of items) {
    if (!selected.includes(item.key) || !Object.hasOwn(fetched, item.key))
      continue
    const points = fetched[item.key]
    if (points === undefined) continue
    found.push({
      key: item.key,
      name: item.label,
      unit: item.unit,
      ...(item.decimals === undefined ? {} : { decimals: item.decimals }),
      axis: item.unit,
      points: points.map<DtChartPoint>((point) => [
        point.ts,
        toChartValue(point.value),
      ]),
    })
  }
  return found
}

/**
 * 将已查询的点位历史转换为图表绘制系列。
 * @param fetched 已查询的点位历史数据
 * @param items 可勾选项列表
 * @param selected 当前勾选键名
 */
export function pointChartSeries(
  fetched: Readonly<Record<string, readonly HistoryPoint[]>>,
  items: readonly TrendItem[],
  selected: readonly string[],
): DtChartSeries[] {
  const found: DtChartSeries[] = []
  for (const item of items) {
    if (!selected.includes(item.key) || !Object.hasOwn(fetched, item.key))
      continue
    const points = fetched[item.key]
    if (points === undefined) continue
    found.push({
      key: item.key,
      name: item.label,
      unit: item.unit,
      axis: item.unit,
      points: points.map<DtChartPoint>((point) => [
        new Date(point.t).toISOString(),
        toChartValue(point.v),
      ]),
    })
  }
  return found
}

/**
 * 判断当前勾选是否包含尚未查询的项。
 * @param hasQueried 是否已执行过查询
 * @param selected 当前勾选键名
 * @param fetched 已查询的数据字典
 */
export function isSelectionDirty(
  hasQueried: boolean,
  selected: readonly string[],
  fetched: Readonly<Record<string, unknown>>,
): boolean {
  return hasQueried && selected.some((key) => !Object.hasOwn(fetched, key))
}

/**
 * 生成查询条件对象的稳定指纹串。
 * @param choice 查询条件对象
 */
export function trendChoiceKey(choice: object): string {
  return JSON.stringify(choice)
}

/**
 * 判断当前勾选或查询条件是否与上次成功查询结果不一致。
 * @param fetched 已查询的数据字典
 * @param selected 当前勾选键名
 * @param keys 上次与当前查询条件指纹
 */
export function isQueryDirty(
  fetched: Readonly<Record<string, unknown>>,
  selected: readonly string[],
  keys: { queried: string | null; current: string },
): boolean {
  if (keys.queried === null) return false
  return (
    isSelectionDirty(true, selected, fetched) || keys.queried !== keys.current
  )
}

/**
 * 生成结果数量超出上限时的截断提示文案。
 * @param cut 被截断的一端
 * @param limit 查询数量上限
 */
export function truncationHint(cut: TrendCutEnd, limit: number): string {
  const kept = cut === 'earlier' ? '最近' : '最早'
  const dropped = cut === 'earlier' ? '更早' : '更晚'
  return (
    `所选时段的记录数超过 ${limit} 条上限，仅显示${kept}的一批记录。` +
    `如需查看${dropped}的记录，请缩小时间范围后重新查询。`
  )
}

/**
 * 统计全部系列的数据点总数。
 * @param series 图表系列集合
 */
export function countTrendPoints(series: readonly DtChartSeries[]): number {
  return series.reduce((total, item) => total + item.points.length, 0)
}
