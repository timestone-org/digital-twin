/** @fileoverview 将按时间分格的明细数据转换为漂移序列视图。 */
import { formatLocalMinute } from '@dt/ui'

import { grouped } from './numbers'
import { recordOf } from './reportBlocks'
import type { ScatterSeries } from './scatterGeometry'

/** 通用明细项记录。 */
type Item = Record<string, unknown>

/**
 * 将原始值提取为记录数组。
 * @param value 原始明细值
 */
function itemsOf(value: unknown): Item[] {
  return (Array.isArray(value) ? value : []).map((one) => recordOf(one))
}

/** 单个时间分格的数据点。 */
interface DriftPoint {
  since: number
  value: number
}

/** 漂移序列图表视图数据。 */
export interface DriftView {
  series: readonly ScatterSeries[]
  xLabel: string
  yLabel: string
  note: string
}

/** 时间跨度换算单位。 */
interface Unit {
  readonly name: string
  readonly ms: number
}

const SECOND = 1000 // 1 秒毫秒数
const MINUTE = 60 * SECOND // 1 分钟毫秒数
const HOUR = 60 * MINUTE // 1 小时毫秒数
const DAY = 24 * HOUR // 1 天毫秒数

const Y_LABEL = '每格的均值' // 纵轴标题

const FINEST: Unit = { name: '秒', ms: SECOND } // 最细时间单位

// 可选时间单位列表（从细到粗）
const UNITS: readonly Unit[] = [
  FINEST,
  { name: '分钟', ms: MINUTE },
  { name: '小时', ms: HOUR },
  { name: '天', ms: DAY },
]

/**
 * 过滤出时间戳与数值均有效的数据点。
 * @param items 原始明细列表
 */
function pointsOf(items: readonly Item[]): DriftPoint[] {
  const kept: DriftPoint[] = []
  for (const item of items) {
    const since = item['since']
    const value = item['value']
    if (typeof since !== 'number' || !Number.isFinite(since)) continue
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    kept.push({ since, value })
  }
  return kept
}

/**
 * 判断块载荷是否为按时间分格的序列数据。
 * @param payload 块载荷数据
 */
export function isDrift(payload: Item): boolean {
  const [first] = itemsOf(payload['items'])
  if (first === undefined) return false
  return typeof first['since'] === 'number' && 'value' in first
}

/**
 * 根据时间跨度选择合适的时间单位。
 * @param span 时间跨度（毫秒）
 */
function unitOf(span: number): Unit {
  let picked = FINEST
  for (const unit of UNITS) {
    if (span >= unit.ms) picked = unit
  }
  return picked
}

/**
 * 构建按时间分格的漂移序列视图；无有效数据点时返回空。
 * @param payload 块载荷数据
 * @param name 序列名称
 */
export function buildDrift(payload: Item, name: string): DriftView | null {
  const points = pointsOf(itemsOf(payload['items']))
  const first = points[0]
  const last = points[points.length - 1]
  if (first === undefined || last === undefined) return null
  const unit = unitOf(last.since - first.since)
  return {
    series: [
      {
        name,
        points: points.map(
          (one) => [(one.since - first.since) / unit.ms, one.value] as const,
        ),
        draw: 'both',
      },
    ],
    xLabel: `距 ${formatLocalMinute(first.since)} 的${unit.name}数`,
    yLabel: Y_LABEL,
    note: `${grouped(points.length)} 格，每格一个均值；起点 ${formatLocalMinute(first.since)}（本地时）`,
  }
}
