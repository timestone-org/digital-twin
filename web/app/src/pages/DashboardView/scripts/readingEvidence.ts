/** @fileoverview 设备行读数的来源、实时采样快照与授权后可用的历史入口。 */
import type { BindingView, CollectPoint, PointSample } from '@dt/contracts'
import type { TableEvidence } from '@dt/modules'
import { listPoints, getSource } from '@/api/collect'
import { pointTrendTo, type TrendLocation } from '@/features/trend/trendLink'
import { formatTimestampMs } from '@/utils/datetime'
import type { ReadPointSample } from '@/runtime/bindingReader'

/** 设备读数依据弹窗的展示行。 */
export interface EvidenceRow {
  fieldKey: string
  label: string
  text: string
  origin: string
  sample: string
  link: TrendLocation | null
}
const kinds = {
  static: '定值演示 · 不代表现场状态，无采样时间和历史',
  computed: '计算结果 · 不是单个点位，不能直接查询历史',
  dataset: '数据台账 · 请在台账中核对记录',
  archive: '历史聚合 · 已按配置的时间区间取数',
  opcua: '正在核对采集来源…',
}
/**
 * 格式化实时采样的状态、时间与质量描述。
 * @param sample 实时点位采样数据
 */
function describe(sample: PointSample | undefined): string {
  if (!sample) return '等待采样，尚无时间和质量信息'
  if (sample.state === 'error') return '未取得有效读数，无法确认采样时间'
  const quality = { good: '质量良好', uncertain: '质量存疑', bad: '质量不可用' }
  return [
    sample.state === 'stale' ? '陈旧读数' : '采样',
    formatTimestampMs(sample.timestampMs),
    quality[sample.quality],
  ].join(' · ')
}
/**
 * 根据表格行与字段绑定生成初始读数依据列表。
 * @param row 选中行的读数依据数据
 * @param bindings 节点的数据绑定列表
 * @param read 读取点位最新采样的函数
 * @param allowed 是否具备采集查看权限
 */
export function evidenceRows(
  row: TableEvidence,
  bindings: readonly BindingView[],
  read: ReadPointSample,
  allowed: boolean,
) {
  const byField = new Map(
    bindings.map((binding) => [binding.fieldKey, binding]),
  )
  return row.cells.map<EvidenceRow>((cell) => {
    const b = byField.get(cell.fieldKey)
    const origin = b ? kinds[b.sourceKind] : '未绑定数据源'
    const result = { ...cell, origin, sample: '', link: null }
    if (!b || b.sourceKind !== 'opcua') return result
    if (!allowed)
      return { ...result, origin: '无采集查看权限，无法查看点位和历史' }
    if (!b.nodeKey) return { ...result, origin: '未配置点位' }
    return { ...result, sample: describe(read(b.nodeKey)) }
  })
}

/**
 * 按点位标识检索对应的采集点位定义。
 * @param key 点位唯一标识
 * @param signal 请求取消信号
 */
async function findPoint(
  key: string,
  signal: AbortSignal,
): Promise<CollectPoint | null> {
  const split = key.indexOf(':')
  if (split < 1) return null
  const sourceId = key.slice(0, split)
  const q = key.slice(split + 1)
  for (let page = 1; ; page++) {
    const result = await listPoints({ sourceId, q, page, size: 200 }, signal)
    const point = result.items.find(
      (p) => p.node_key === key && p.source_id === sourceId,
    )
    if (point) return point
    if (!result.items.length || page * result.size >= result.total) return null
    signal.throwIfAborted()
  }
}

/**
 * 补齐采集点位的来源名称及可用的历史趋势入口。
 * @param rows 初始读数依据列表
 * @param bindings 节点的数据绑定列表
 * @param signal 请求取消信号
 */
export async function resolveOrigins(
  rows: EvidenceRow[],
  bindings: readonly BindingView[],
  signal: AbortSignal,
) {
  const sources = new Map<string, Promise<string>>()
  const points = new Map<string, Promise<CollectPoint | null>>()
  const now = Date.now()
  return Promise.all(
    rows.map(async (row) => {
      const binding = bindings.find((b) => b.fieldKey === row.fieldKey)
      if (!binding?.nodeKey || binding.sourceKind !== 'opcua') return row
      try {
        const key = binding.nodeKey
        const lookup = points.get(key) ?? findPoint(key, signal)
        points.set(key, lookup)
        const point = await lookup
        if (!point) return { ...row, origin: '点位已移除或不可访问' }
        signal.throwIfAborted()
        const name =
          sources.get(point.source_id) ??
          getSource(point.source_id, signal).then((s) => s.name)
        sources.set(point.source_id, name)
        const origin = (await name) + ' / ' + point.name
        return withHistory(row, point, key, origin, now)
      } catch {
        return { ...row, origin: '无法核对来源，请检查权限或稍后重试' }
      }
    }),
  )
}

/**
 * 为读数依据行附加来源说明与数值点位历史趋势链接。
 * @param row 读数依据行
 * @param point 采集点位信息
 * @param key 点位唯一标识
 * @param origin 来源展示文案
 * @param now 当前时间戳（毫秒）
 */
function withHistory(
  row: EvidenceRow,
  point: CollectPoint,
  key: string,
  origin: string,
  now: number,
): EvidenceRow {
  const numeric = ['float', 'int'].includes(point.data_type)
  const link = numeric
    ? pointTrendTo(point, {
        nodeKeys: [key],
        fromMs: now - 3600000,
        toMs: now,
        interval: '1m',
        aggregate: 'avg',
      })
    : null
  const note = !numeric
    ? ' · 非数值点位'
    : !point.archive_enabled
      ? ' · 当前未归档，可查看已保留历史'
      : ''
  return { ...row, origin: origin + note, link }
}
