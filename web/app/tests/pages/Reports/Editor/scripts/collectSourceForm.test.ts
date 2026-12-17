/** @fileoverview 采集数据来源表单校验、点位编码生成、引用检查与报告期步进。 */
import { describe, expect, it } from 'vitest'
import {
  collectPointKeyFrom,
  collectSourceIsUsed,
  emptyCollectSource,
  metricsForCollectSource,
  validateCollectSource,
} from '@/pages/Reports/Editor/scripts/collectSourceForm'
import { stepReportPeriod } from '@/pages/Reports/scripts/reportPeriod'

describe('采集数据来源配置', () => {
  it('自动将采集点位码转为合法且唯一的字段编码', () => {
    const existing = new Set(['p_101'])
    expect(collectPointKeyFrom({ code: '101' }, existing)).toBe('p_101_2')
    expect(collectPointKeyFrom({ code: 'chiller.temp-1' }, new Set())).toBe(
      'chiller_temp_1',
    )
  })

  it('校验编码、窗口、偏移与点位列表', () => {
    const valid = {
      ...emptyCollectSource(),
      code: 'chiller_arc',
      name: '冷机归档',
      points: [{ node_key: 's1:t', key: 'temp', name: '温度', unit: '℃' }],
    }
    expect(() => validateCollectSource(valid)).not.toThrow()
    expect(() => validateCollectSource({ ...valid, code: '1bad' })).toThrow(
      '来源编码',
    )
    expect(() => validateCollectSource({ ...valid, points: [] })).toThrow(
      '至少选择 1 个',
    )
    expect(() => validateCollectSource({ ...valid, window: 'bad' })).toThrow(
      '取数窗口',
    )
  })

  it('检测正文与指标对 collect: 来源的引用并支持一键生成指标', () => {
    const source = {
      ...emptyCollectSource(),
      code: 'live1',
      name: '实时监测',
      mode: 'live' as const,
      points: [
        { node_key: 's1:a', key: 'temp', name: '温度', unit: '℃' },
        { node_key: 's1:b', key: 'press', name: '压力', unit: 'kPa' },
      ],
    }
    expect(
      collectSourceIsUsed(
        { type: 'doc' },
        [{ name: '实时温度', table: 'collect:live1', key: 'temp' }],
        'live1',
      ),
    ).toBe(true)
    expect(collectSourceIsUsed({ type: 'doc' }, [], 'live1')).toBe(false)

    const generated = metricsForCollectSource(source, [
      { name: '已有', table: 'collect:live1', key: 'temp' },
    ])
    expect(generated).toEqual([
      {
        name: '实时监测_压力',
        table: 'collect:live1',
        key: 'press',
        mode: 'latest',
        agg: 'last',
        offset: 0,
        unit: 'kPa',
      },
    ])
  })
})

describe('报告期前后步进', () => {
  it('按日/月/季/年正确跨年跨月进位', () => {
    expect(stepReportPeriod('2026-01-01', 'day', -1)).toBe('2025-12-31')
    expect(stepReportPeriod('2026-01', 'month', -1)).toBe('2025-12')
    expect(stepReportPeriod('2026-12', 'month', 1)).toBe('2027-01')
    expect(stepReportPeriod('2026Q1', 'quarter', -1)).toBe('2025Q4')
    expect(stepReportPeriod('2026Q4', 'quarter', 1)).toBe('2027Q1')
    expect(stepReportPeriod('2026', 'year', -1)).toBe('2025')
    expect(stepReportPeriod('invalid', 'month', 1)).toBe('invalid')
  })
})
