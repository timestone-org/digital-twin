/** @fileoverview 台账列配置的来源徽标、聚合口径说明、排序与来源详情文案映射。 */

import {
  DATASET_AGG_FUNCS,
  DATASET_COLUMN_SOURCES,
  DATASET_COLUMN_TYPES,
} from '@dt/contracts'
import type {
  DatasetAggFunc,
  DatasetColumn,
  DatasetColumnSource,
  DatasetColumnType,
  DtIntent,
  DtSelectOption,
} from '@dt/contracts'

/** 列来源的展示标签、语义与说明。 */
export interface ColumnSourceMeta {
  label: string
  intent: DtIntent
  hint: string
}

// 列来源的展示元数据
const SOURCE_META: Record<DatasetColumnSource, ColumnSourceMeta> = {
  manual: {
    label: '人工录入',
    intent: 'neutral',
    hint: '由人在录入表单里填写。',
  },
  point: {
    label: '点位汇总',
    intent: 'primary',
    hint: '绑一个点位，按台账周期从点位历史汇总出一个数。',
  },
  formula: {
    label: '公式计算',
    intent: 'success',
    hint: '由公式算出，不接受手工填写。',
  },
}

/**
 * 获取列来源对应的展示标签与说明；未知来源原样展示。
 * @param source 列来源代码
 */
export function sourceMeta(source: string): ColumnSourceMeta {
  const known = DATASET_COLUMN_SOURCES.find((one) => one === source)
  if (known !== undefined) return SOURCE_META[known]
  return {
    label: source,
    intent: 'warning',
    hint: '暂不支持该来源类型，当前显示服务端返回的原始值。',
  }
}

/** 聚合口径的短标签与说明文案。 */
export interface AggMeta {
  label: string
  desc: string
}

// 聚合口径的展示元数据
const AGG_META: Record<DatasetAggFunc, AggMeta> = {
  avg: {
    label: '平均值',
    desc: '周期内所有样本的算术平均，适合温度、压力这类连续量。',
  },
  min: { label: '最小值', desc: '周期内的最小样本值。' },
  max: { label: '最大值', desc: '周期内的最大样本值。' },
  last: {
    label: '末值',
    desc: '周期内最后一个样本值，适合水位、料位这类状态量。',
  },
  first: { label: '首值', desc: '周期内第一个样本值。' },
  sum: {
    label: '求和',
    desc: '周期内所有样本值相加。⚠ 电表、水表这类累计读数相加没有意义，那种要用「增量」。',
  },
  count: {
    label: '样本数',
    desc: '统计周期内采集的样本数，可用于检查采集连续性。',
  },
  delta: {
    label: '增量',
    desc: '本周期末值减上一周期末值，适合累计量表。⚠ 跨周期取数，第一个周期没有上一桶因而为空。',
  },
}

/**
 * 获取聚合口径对应的标签与说明；未知口径保留原始代码。
 * @param agg 聚合口径代码
 */
export function aggMeta(agg: string): AggMeta {
  const known = DATASET_AGG_FUNCS.find((one) => one === agg)
  if (known !== undefined) return AGG_META[known]
  return { label: agg, desc: '后端新增的取数口径，界面暂无说明。' }
}

// 列数据类型的展示名称
const TYPE_LABELS: Record<DatasetColumnType, string> = {
  number: '数值',
  string: '文本',
  bool: '布尔',
}

/**
 * 获取列数据类型的展示名称；未知类型原样返回。
 * @param dataType 列数据类型代码
 */
export function typeLabel(dataType: string): string {
  const known = DATASET_COLUMN_TYPES.find((one) => one === dataType)
  return known === undefined ? dataType : TYPE_LABELS[known]
}

// 列来源下拉选项
export const SOURCE_OPTIONS: readonly DtSelectOption[] =
  DATASET_COLUMN_SOURCES.map((source) => ({
    value: source,
    label: sourceMeta(source).label,
  }))

// 列数据类型下拉选项
export const TYPE_OPTIONS: readonly DtSelectOption[] = DATASET_COLUMN_TYPES.map(
  (dataType) => ({ value: dataType, label: typeLabel(dataType) }),
)

// 聚合口径下拉选项（包含原始代码）
export const AGG_OPTIONS: readonly DtSelectOption[] = DATASET_AGG_FUNCS.map(
  (agg) => ({ value: agg, label: `${aggMeta(agg).label} ${agg}` }),
)

/**
 * 生成包含当前值在内的聚合口径下拉选项。
 * @param current 当前列的聚合口径代码
 */
export function aggOptionsFor(current: string): DtSelectOption[] {
  if (AGG_OPTIONS.some((one) => one.value === current)) return [...AGG_OPTIONS]
  return [
    ...AGG_OPTIONS,
    { value: current, label: `${current}（暂不支持该选项）` },
  ]
}

/**
 * 按顺序索引升序排列列定义副本。
 * @param columns 待排序的列定义列表
 */
export function sortByOrder(
  columns: readonly DatasetColumn[],
): DatasetColumn[] {
  return [...columns].sort(
    (left, right) => left.order_index - right.order_index,
  )
}

/** 列来源详情的展示信息。 */
export interface ColumnSourceDetail {
  /** 聚合口径短标签，仅点位汇总列有值。 */
  aggLabel: string | null
  /** 来源详情主体文本。 */
  text: string
  /** 悬停时展示的完整说明。 */
  title: string
}

/**
 * 生成指定列的来源详情展示内容。
 * @param column 台账列定义
 */
export function sourceDetail(column: DatasetColumn): ColumnSourceDetail {
  if (column.source === 'point') return pointDetail(column)
  if (column.source === 'formula') {
    const formula = column.formula ?? ''
    return {
      aggLabel: null,
      text: formula === '' ? '尚未配置公式' : formula,
      title:
        formula === '' ? '当前列的来源为公式，但尚未填写公式内容。' : formula,
    }
  }
  return {
    aggLabel: null,
    text: '人工填写',
    title: sourceMeta(column.source).hint,
  }
}

// 点位标识中的数据源 UUID 前缀
const UUID_SOURCE_PREFIX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(.+)$/i

/**
 * 去除点位标识前的数据源 UUID 前缀，非 UUID 前缀原样保留。
 * @param nodeKey 点位标识
 */
export function compactNodeKey(nodeKey: string): string {
  const matched = UUID_SOURCE_PREFIX.exec(nodeKey)
  return matched?.[1] ?? nodeKey
}

/**
 * 生成点位汇总列的来源详情展示内容。
 * @param column 点位汇总列定义
 */
function pointDetail(column: DatasetColumn): ColumnSourceDetail {
  const meta = aggMeta(column.agg)
  const nodeKey = column.node_key ?? ''
  const bound = nodeKey === '' ? '尚未绑定点位' : nodeKey
  const display = nodeKey === '' ? '尚未绑定点位' : compactNodeKey(nodeKey)
  return {
    aggLabel: meta.label,
    text: display,
    title: `${meta.label}｜${bound}\n${meta.desc}`,
  }
}
