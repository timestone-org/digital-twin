/**
 * @fileoverview 格式化台账取数方式与周期展示摘要。
 */

import type { DatasetTableSummary } from '@dt/contracts'

const SECOND_MS = 1000 // 一秒对应的毫秒数
const MINUTE_MS = 60 * SECOND_MS // 一分钟对应的毫秒数
const HOUR_MS = 60 * MINUTE_MS // 一小时对应的毫秒数
const DAY_MS = 24 * HOUR_MS // 一天对应的毫秒数

/**
 * 将毫秒周期格式化为可读时长文案。
 * @param intervalMs 周期时长（毫秒）
 */
export function formatInterval(intervalMs: number): string {
  const units: readonly (readonly [number, string])[] = [
    [DAY_MS, '天'],
    [HOUR_MS, '小时'],
    [MINUTE_MS, '分钟'],
    [SECOND_MS, '秒'],
  ]
  for (const [size, unit] of units) {
    if (intervalMs >= size && intervalMs % size === 0) {
      return `${intervalMs / size} ${unit}`
    }
  }
  return `${intervalMs} 毫秒`
}

/** 台账取数方式展示标签与说明。 */
export interface CollectSummary {
  label: string
  hint: string
}

/**
 * 生成台账取数方式的展示标签与提示文案。
 * @param table 台账摘要
 */
export function collectSummary(table: DatasetTableSummary): CollectSummary {
  if (table.collect_mode === 'manual') {
    return { label: '人工录入', hint: '行由人手工填，不从点位历史汇总。' }
  }
  if (table.collect_mode === 'aggregate') {
    const every = formatInterval(table.collect_interval_ms)
    return {
      label: `自动采集 · 每 ${every}`,
      hint: `每 ${every}从点位历史汇总出一行。`,
    }
  }
  return {
    label: table.collect_mode,
    hint: '暂不支持该取数方式，当前显示服务端返回的原始值。',
  }
}
