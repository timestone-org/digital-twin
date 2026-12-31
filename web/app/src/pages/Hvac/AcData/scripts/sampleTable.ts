/** @fileoverview 空调原始数据表格的列定义、读数格式化与行数据转换工具。 */
import type { AcMetric, DtDataColumn, RawSample } from '@dt/contracts'

import { formatDateTime } from '@/utils/datetime'

const MISSING = '—' // 缺失读数占位符
const DISPLAY_DIGITS = 3 // 读数显示最大小数位数

/** 原始数据表格列定义。 */
export interface SampleColumn extends DtDataColumn {
  slot: `cell-${string}`
}

/** 原始数据表格行数据。 */
export interface SampleRow {
  id: string
  cells: Record<string, string>
}

/**
 * 根据指标目录生成采样表格列定义。
 * @param metrics 指标目录
 */
export function toSampleColumns(metrics: readonly AcMetric[]): SampleColumn[] {
  return [
    {
      key: 'ts',
      slot: 'cell-ts',
      label: '时刻',
      width: '12rem',
      sticky: 'start',
    },
    ...metrics.map((metric) => ({
      key: metric.key,
      slot: `cell-${metric.key}` as const,
      label:
        metric.unit === '' ? metric.name : `${metric.name}（${metric.unit}）`,
      width: '9rem',
      align: 'right' as const,
    })),
  ]
}

/**
 * 将单个采样读数格式化为展示文本。
 * @param value 采样读数
 */
export function formatReading(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return MISSING
  return String(Number(value.toFixed(DISPLAY_DIGITS)))
}

/**
 * 将单条采样记录转换为表格展示行。
 * @param sample 单条原始采样记录
 * @param metrics 指标目录
 */
export function toSampleRow(
  sample: RawSample,
  metrics: readonly AcMetric[],
): SampleRow {
  const { ts, ...rest } = sample
  const readings: Record<string, number | null> = rest
  const cells: Record<string, string> = { ts: formatDateTime(ts) }
  for (const metric of metrics) {
    cells[metric.key] = formatReading(readings[metric.key])
  }
  return { id: ts, cells }
}
