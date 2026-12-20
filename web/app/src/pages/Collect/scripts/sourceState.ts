/** @fileoverview 采集数据源运行态的展示文案、错误摘要与点位缺口计算。 */
import type { CollectSourceRuntime, DtIntent } from '@dt/contracts'

/** 运行态展示标签与语义色档。 */
export interface StateLook {
  label: string
  intent: DtIntent
}

// 运行态展示文案与色档映射
const LOOKS: Record<string, StateLook> = {
  online: { label: '采集中', intent: 'success' },
  connecting: { label: '连接中', intent: 'warning' },
  offline: { label: '已断开', intent: 'danger' },
  unknown: { label: '未接管', intent: 'neutral' },
}

const FALLBACK: StateLook = { label: '未知', intent: 'neutral' } // 未识别运行态的默认展示

/**
 * 获取指定运行态对应的展示文案与色档。
 * @param state 数据源运行态标识
 */
export function stateLook(state: string): StateLook {
  return LOOKS[state] ?? FALLBACK
}

// 错误归类到中文标签的映射
const CATEGORY_LABELS: Record<string, string> = {
  transient: '网络抖动',
  config: '配置有误',
  auth: '认证被拒',
}

/**
 * 将运行态错误信息格式化为可读摘要；无错误时返回 null。
 * @param runtime 数据源运行态对象
 */
export function errorSummary(runtime: CollectSourceRuntime): string | null {
  const { error_category: category, error_detail: detail } = runtime
  if (category === null && detail === null) return null
  const label = category === null ? '采集异常' : CATEGORY_LABELS[category]
  return detail === null ? (label ?? '采集异常') : `${label}（${detail}）`
}

/**
 * 计算在线数据源已配置但未实际采集到的点位缺口数量；无缺口时返回 null。
 * @param configured 已配置的点位数量
 * @param runtime 数据源运行态对象
 */
export function missingPoints(
  configured: number,
  runtime: CollectSourceRuntime,
): number | null {
  if (runtime.state !== 'online') return null
  const gap = configured - runtime.point_count
  return gap > 0 ? gap : null
}
