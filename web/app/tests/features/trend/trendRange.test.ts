/** @fileoverview 验证趋势图时间范围预设解析、自定义校验与 ISO 时间窗格式化行为。 */
import { describe, expect, it } from 'vitest'

import {
  TREND_RANGE_CUSTOM,
  TREND_RANGE_DEFAULT,
  defaultTrendRange,
  resolveTrendRange,
  toIsoWindow,
} from '@/features/trend/trendRange'

const NOW = Date.parse('2026-08-24T12:00:00.000Z') // 固定参考当前时间戳

/** 验证趋势时间范围的默认档位、预设计算与自定义校验。 */
describe('时间范围', () => {
  /** 验证默认时间范围选用 24 小时预设且清空自定义端点。 */
  it('默认档是最近 24 小时，且自定义两端留空', () => {
    expect(defaultTrendRange()).toEqual({
      preset: TREND_RANGE_DEFAULT,
      from: '',
      to: '',
    })
  })

  /** 验证预设时间范围相对于当前时刻向前推算。 */
  it('预设档从当前时刻往回算', () => {
    const { window } = resolveTrendRange(
      { preset: '6h', from: '', to: '' },
      NOW,
    )
    expect(window).toEqual({ fromMs: NOW - 6 * 3_600_000, toMs: NOW })
  })

  /** 验证未知预设档位回落为最近 24 小时。 */
  it('不认识的档回落 24 小时，而不是给一个空窗口', () => {
    const { window } = resolveTrendRange(
      { preset: 'forever', from: '', to: '' },
      NOW,
    )
    expect(window?.fromMs).toBe(NOW - 24 * 3_600_000)
  })

  /** 验证自定义范围缺少起止时间时返回明确校验提示。 */
  it('自定义档缺一端时说清缺什么', () => {
    const { window, problem } = resolveTrendRange(
      { preset: TREND_RANGE_CUSTOM, from: '2026-08-01T00:00:00.000Z', to: '' },
      NOW,
    )
    expect(window).toBe(null)
    expect(problem).toContain('开始时间和结束时间')
  })

  /** 验证自定义范围起止倒置时返回校验错误。 */
  it('自定义档倒置时挡在发请求之前', () => {
    const { window, problem } = resolveTrendRange(
      {
        preset: TREND_RANGE_CUSTOM,
        from: '2026-08-02T00:00:00.000Z',
        to: '2026-08-01T00:00:00.000Z',
      },
      NOW,
    )
    expect(window).toBe(null)
    expect(problem).toContain('早于')
  })

  /** 验证合法自定义范围可解析并转换为 ISO 时间窗。 */
  it('自定义档两端合法时给出这一段', () => {
    const { window, problem } = resolveTrendRange(
      {
        preset: TREND_RANGE_CUSTOM,
        from: '2026-08-01T00:00:00.000Z',
        to: '2026-08-02T00:00:00.000Z',
      },
      NOW,
    )
    expect(problem).toBe(null)
    expect(toIsoWindow(window ?? { fromMs: 0, toMs: 0 })).toEqual({
      since: '2026-08-01T00:00:00.000Z',
      until: '2026-08-02T00:00:00.000Z',
    })
  })

  /** 验证时间窗端点输出为 UTC RFC3339 字符串。 */
  it('窗口两端换成 UTC RFC3339 才发出去', () => {
    expect(toIsoWindow({ fromMs: NOW, toMs: NOW + 1000 })).toEqual({
      since: '2026-08-24T12:00:00.000Z',
      until: '2026-08-24T12:00:01.000Z',
    })
  })
})
