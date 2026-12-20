/** @fileoverview 定义结果展示面板的分区顺序、标题与内容块分组规则。 */

// 结果展示分区的固定渲染顺序
export const ZONE_ORDER = [
  'step',
  'stats',
  'charts',
  'formula',
  'table',
] as const

/** 结果展示分区标识联合类型。 */
export type ReportZone = (typeof ZONE_ORDER)[number]

// 各分区在锚点导航与小标题中展示的中文名称
export const ZONE_TITLES: Record<ReportZone, string> = {
  step: '步骤概览',
  stats: '关键指标',
  charts: '对比图',
  formula: '计算公式',
  table: '完整数据',
}

export const TABLE_ZONE: ReportZone = 'table' // 完整数据分区标识
export const CHART_ZONE: ReportZone = 'charts' // 对比图分区标识
export const FORMULA_ZONE: ReportZone = 'formula' // 计算公式分区标识

// 排在完整数据分区之前的分区顺序列表
export const LEAD_ZONES: readonly ReportZone[] = ZONE_ORDER.filter(
  (zone) => zone !== TABLE_ZONE,
)

/**
 * 判断给定字符串是否为合法的结果展示分区标识。
 * @param value 待校验的分区字符串
 */
export function isReportZone(value: string): value is ReportZone {
  return ZONE_ORDER.some((zone) => zone === value)
}

/** 单个结果分区及其包含的内容块集合。 */
export interface ZoneGroup<T> {
  zone: ReportZone
  blocks: T[]
}

/**
 * 按固定分区顺序对结果块分组并忽略空分区。
 * @param blocks 待分组的结果块列表
 * @param zones 需要保留的分区集合，默认为全部分区
 */
export function groupByZone<T extends { zone: ReportZone }>(
  blocks: readonly T[],
  zones: readonly ReportZone[] = ZONE_ORDER,
): ZoneGroup<T>[] {
  const groups: ZoneGroup<T>[] = []
  for (const zone of ZONE_ORDER) {
    if (!zones.includes(zone)) continue
    const kept = blocks.filter((block) => block.zone === zone)
    if (kept.length > 0) groups.push({ zone, blocks: kept })
  }
  return groups
}

/**
 * 筛选出归属于指定输出端口的结果块。
 * @param blocks 待筛选的结果块列表
 * @param port 目标端口名称，空串表示节点级块
 */
export function blocksOfPort<T extends { port: string }>(
  blocks: readonly T[],
  port: string,
): T[] {
  return blocks.filter((block) => block.port === port)
}

/**
 * 确保指定分区在分组列表中按固定顺序占有一个位置。
 * @param groups 已按固定顺序排列的分区组列表
 * @param zone 需要确保存在的分区标识
 */
export function withZone<T>(
  groups: readonly ZoneGroup<T>[],
  zone: ReportZone,
): ZoneGroup<T>[] {
  if (groups.some((group) => group.zone === zone)) return [...groups]
  const seat = ZONE_ORDER.indexOf(zone)
  const at = groups.findIndex((group) => ZONE_ORDER.indexOf(group.zone) > seat)
  const one: ZoneGroup<T> = { zone, blocks: [] }
  if (at < 0) return [...groups, one]
  return [...groups.slice(0, at), one, ...groups.slice(at)]
}
