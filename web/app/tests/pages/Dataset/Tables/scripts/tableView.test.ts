/**
 * @fileoverview 台账列表关键字匹配与保留期文案格式化的契约测试。
 */
import { describe, expect, it } from 'vitest'
import type { DatasetTableSummary } from '@dt/contracts'

import {
  matchesKeyword,
  retentionLabel,
} from '@/pages/Dataset/Tables/scripts/tableView'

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

/** 验证列表关键字对名称和编码的匹配规则。 */
describe('关键字匹配', () => {
  /** 验证空白关键字匹配所有台账行。 */
  it('空关键字放行所有行', () => {
    expect(matchesKeyword(table(), '   ')).toBe(true)
  })

  /** 验证关键字可同时命中台账名称与编码。 */
  it('名称与编码都在匹配范围内', () => {
    expect(matchesKeyword(table(), '能耗')).toBe(true)
    expect(matchesKeyword(table(), 'energy')).toBe(true)
  })

  /** 验证关键字匹配忽略英文字母大小写。 */
  it('大小写不敏感——编码是 ASCII，人不会记得自己当初填的是哪种', () => {
    expect(matchesKeyword(table(), 'ENERGY')).toBe(true)
  })

  /** 验证名称和编码均不命中时返回 false。 */
  it('都不沾边就不匹配', () => {
    expect(matchesKeyword(table(), '燃气')).toBe(false)
  })
})

/** 验证台账保留期的展示文本规则。 */
describe('保留期', () => {
  /** 验证保留期为空时显示为永久。 */
  it('null 读作永久，不是「0 天」', () => {
    expect(retentionLabel(null)).toBe('永久')
  })

  /** 验证指定保留天数时按天数格式化显示。 */
  it('给了天数就照说', () => {
    expect(retentionLabel(90)).toBe('90 天')
  })
})
