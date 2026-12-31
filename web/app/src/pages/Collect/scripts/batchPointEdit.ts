/** @fileoverview 批量点位编辑的预览与校验，点位编码保持稳定。 */
import type { CollectPoint, CollectPointUpdateInput } from '@dt/contracts'
import {
  COLLECT_MIN_ARCHIVE_HEARTBEAT_MS,
  COLLECT_MIN_INTERVAL_MS,
} from '@dt/contracts'

// 支持批量修改的点位字段选项
export const BATCH_FIELDS = [
  { value: 'unit', label: '单位' },
  { value: 'sampling_interval_ms', label: '采样间隔（毫秒）' },
  { value: 'deadband', label: '归档死区' },
  { value: 'archive_max_interval_ms', label: '归档心跳（毫秒）' },
  { value: 'name_prefix', label: '名称添加前缀' },
]

// 各批量编辑字段的输入占位与提示文案
export const BATCH_FIELD_GUIDES: Readonly<
  Record<string, { readonly placeholder: string; readonly hint: string }>
> = {
  unit: {
    placeholder: '如：℃、kPa（留空将清空单位）',
    hint: '统一修改所选点位的展示单位；留空并预览可将单位清空。',
  },
  sampling_interval_ms: {
    placeholder: '如：1000',
    hint: `请输入不少于 ${COLLECT_MIN_INTERVAL_MS} 毫秒的整数。`,
  },
  deadband: {
    placeholder: '如：0.5',
    hint: '请输入不小于 0 的数值；设为 0 表示数值变化即归档。',
  },
  archive_max_interval_ms: {
    placeholder: '如：60000',
    hint: `请输入不少于 ${COLLECT_MIN_ARCHIVE_HEARTBEAT_MS} 毫秒的整数。`,
  },
  name_prefix: {
    placeholder: '如：1号车间_',
    hint: '批量在现有点位名称前添加前缀，总长度不超过 128 字符。',
  },
}
/** 单条点位批量编辑的变更预览与更新载荷。 */
export interface PointEditPreview {
  id: string
  name: string
  before: string
  after: string
  input: CollectPointUpdateInput
}

/**
 * 校验目标值并生成所选点位的批量编辑预览列表。
 * @param points 待修改的点位集合
 * @param field 目标字段名
 * @param value 目标字段输入值
 */
export function previewPointEdits(
  points: readonly CollectPoint[],
  field: string,
  value: string,
): PointEditPreview[] {
  const text = value.trim()
  const number = validateValue(field, text)
  return points
    .map((point) => {
      const input = patchOf(point, field, text, number)
      const values: Record<string, string | number | null> = {
        unit: point.unit,
        sampling_interval_ms: point.sampling_interval_ms,
        deadband: point.deadband,
        archive_max_interval_ms: point.archive_max_interval_ms,
        name_prefix: point.name,
      }
      const before = String(values[field] ?? '')
      return {
        id: point.id,
        name: point.name,
        before,
        after: String(Object.values(input)[0] ?? ''),
        input,
      }
    })
    .filter((row) => row.before !== row.after)
}

/**
 * 构造单个点位的字段更新载荷。
 * @param point 目标点位
 * @param field 目标字段名
 * @param text 去除首尾空白后的输入文本
 * @param number 解析后的数值
 */
function patchOf(
  point: CollectPoint,
  field: string,
  text: string,
  number: number,
): CollectPointUpdateInput {
  if (field === 'unit') return { unit: text || null }
  if (field === 'sampling_interval_ms') return { sampling_interval_ms: number }
  if (field === 'deadband') return { deadband: number }
  if (field === 'archive_max_interval_ms')
    return { archive_max_interval_ms: number }
  if (field === 'name_prefix') {
    const name = text + point.name
    if (name.length > 128)
      throw new Error('添加前缀后的名称不能超过 128 个字符')
    return { name }
  }
  throw new Error('不支持的批量字段')
}

/**
 * 校验批量编辑输入值并返回解析后的数值。
 * @param field 目标字段名
 * @param text 去除首尾空白后的输入文本
 */
function validateValue(field: string, text: string): number {
  if (field === 'name_prefix' && text === '') throw new Error('请填写名称前缀')
  const number = Number(text)
  const numeric = [
    'sampling_interval_ms',
    'deadband',
    'archive_max_interval_ms',
  ].includes(field)
  if (numeric) validateNumber(field, text, number)
  return number
}

/**
 * 校验数值型批量编辑字段的合法性与取值下限。
 * @param field 目标字段名
 * @param text 去除首尾空白后的输入文本
 * @param number 解析后的数值
 */
function validateNumber(field: string, text: string, number: number): void {
  if (text === '' || !Number.isFinite(number) || number < 0)
    throw new Error('请填写有效的非负数')
  if (field === 'deadband') return
  const minimum =
    field === 'archive_max_interval_ms'
      ? COLLECT_MIN_ARCHIVE_HEARTBEAT_MS
      : COLLECT_MIN_INTERVAL_MS
  if (!Number.isInteger(number) || number < minimum)
    throw new Error(`间隔必须是至少 ${minimum} 毫秒的整数`)
}
