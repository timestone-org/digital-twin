/**
 * @fileoverview 采集周期格式化与取数方式摘要文案的契约测试。
 */
import { describe, expect, it } from 'vitest'
import type { DatasetCollectMode, DatasetTableSummary } from '@dt/contracts'

import {
  collectSummary,
  formatInterval,
} from '@/pages/Dataset/scripts/collectSummary'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造测试用台账摘要对象。
 * @param over 需要覆盖的摘要字段
 */
function table(over: Partial<DatasetTableSummary> = {}): DatasetTableSummary {
  return {
    id: 't1',
    code: 'energy_log',
    name: '能耗台账',
    description: null,
    collect_mode: 'manual',
    collect_interval_ms: 60_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/** 验证采集时间桶宽的可读文本格式化规则。 */
describe('桶宽的人话', () => {
  /** 验证常见整除毫秒值换算为对应时间单位文案。 */
  it.each([
    [1000, '1 秒'],
    [90_000, '90 秒'],
    [300_000, '5 分钟'],
    [3_600_000, '1 小时'],
    [86_400_000, '1 天'],
  ])('%i 毫秒读作 %s', (ms, text) => {
    expect(formatInterval(ms)).toBe(text)
  })

  /** 验证不能整除更大单位时不进行进位取整。 */
  it('⚠ 不整除就不进位：台账周期要拿去对采集节拍，四舍五入过的数对不上', () => {
    expect(formatInterval(90_000)).not.toContain('分钟')
  })

  /** 验证不足一秒的周期保留毫秒单位显示。 */
  it('比一秒还短的桶宽照实说毫秒，不显示成 0 秒', () => {
    expect(formatInterval(500)).toBe('500 毫秒')
  })
})

/** 验证不同取数方式对应的标签与说明文案。 */
describe('取数方式', () => {
  /** 验证人工录入模式仅返回名称且不附带采集周期。 */
  it('人工录入不提周期——它根本不按周期采', () => {
    expect(collectSummary(table()).label).toBe('人工录入')
  })

  /** 验证自动采集模式展示组合标签与来源提示。 */
  it('自动采集把周期一起说出来', () => {
    const summary = collectSummary(
      table({ collect_mode: 'aggregate', collect_interval_ms: 3_600_000 }),
    )
    expect(summary.label).toBe('自动采集 · 每 1 小时')
    expect(summary.hint).toContain('从点位历史汇总')
  })

  /** 验证未知取数方式原样展示代码并给出暂不支持提示。 */
  it('⚠ 认不出的档位显示原始代码：显示成空白会被读成「这张台账没配」', () => {
    const unknown = table({ collect_mode: 'stream' as DatasetCollectMode })
    expect(collectSummary(unknown).label).toBe('stream')
    expect(collectSummary(unknown).hint).toContain('暂不支持')
  })
})
