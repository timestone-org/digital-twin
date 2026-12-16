/**
 * @fileoverview 实时读数在表格里的三档长相。
 *
 * ⚠ 「没收到过」「取不到」「陈旧」合并任意两档都会造出一条假读数。这一组
 * 用例就是那三档的分界线。
 */
import { describe, expect, it } from 'vitest'
import type { PointSample } from '@dt/contracts'

import {
  formatPointValue,
  formatSample,
} from '@/pages/Collect/scripts/liveFormat'
import {
  errorSummary,
  missingPoints,
  stateLook,
} from '@/pages/Collect/scripts/sourceState'

const AT_MS = Date.UTC(2026, 7, 16, 2, 0, 0)
/** 一天前的采样时刻。用来验「值没变不等于读数有问题」。 */
const A_DAY_AGO_MS = AT_MS - 86_400_000

function ok(value: unknown): PointSample {
  return { state: 'ok', value, timestampMs: AT_MS, quality: 'good' }
}

describe('读数的三档', () => {
  it('没收到过时既不写 0 也不写值，只说「未上报」', () => {
    const look = formatSample(undefined, '℃')
    expect(look.text).toBe('—')
    expect(look.badge).toBe('未上报')
  })

  it('取不到时把原因带出来', () => {
    const look = formatSample(
      { state: 'error', errorMessage: '点位暂无快照值' },
      null,
    )
    expect([look.text, look.badge]).toEqual(['—', '读取失败'])
    expect(look.reason).toBe('点位暂无快照值')
  })

  it('很久没变的值照显示，不因为时刻旧就挂徽标', () => {
    // 订阅只在值变化时回调，一天变一次的点位每天有 23 小时时刻是「旧」的
    const look = formatSample(
      { state: 'ok', value: 12, timestampMs: A_DAY_AGO_MS, quality: 'good' },
      '℃',
    )
    expect(look.text).toBe('12 ℃')
    expect(look.badge).toBeNull()
  })

  it('数据源未在线时给最后读数加陈旧标签', () => {
    const look = formatSample(
      {
        state: 'stale',
        value: 12,
        timestampMs: AT_MS,
        quality: 'good',
        errorMessage: '数据源当前未在线',
      },
      '℃',
      AT_MS,
    )
    expect(look).toMatchObject({
      text: '12 ℃',
      badge: '陈旧',
      intent: 'warning',
      reason: '数据源当前未在线',
    })
  })

  it('⚠ 不是今天的采样带上月日，三天前的值不会看着像刚刚', () => {
    const threeDaysAgo = new Date(2026, 7, 13, 14, 3, 22).getTime()
    const now = new Date(2026, 7, 16, 10, 0, 0).getTime()
    const look = formatSample(
      { state: 'ok', value: 1, timestampMs: threeDaysAgo, quality: 'good' },
      null,
      now,
    )
    expect(look.at).toBe('08-13 14:03:22')
  })

  it('今天的采样只给时分秒', () => {
    const earlier = new Date(2026, 7, 16, 9, 5, 0).getTime()
    const now = new Date(2026, 7, 16, 10, 0, 0).getTime()
    const look = formatSample(
      { state: 'ok', value: 1, timestampMs: earlier, quality: 'good' },
      null,
      now,
    )
    expect(look.at).toBe('09:05:00')
  })

  it('正常现值没有徽标', () => {
    expect(formatSample(ok(12), '℃').badge).toBeNull()
  })
})

describe('值本身', () => {
  it('0 是合法读数，不当成「没有值」', () => {
    expect(formatSample(ok(0), null).text).toBe('0')
  })

  it('false 是合法读数', () => {
    expect(formatSample(ok(false), null).text).toBe('false')
  })

  it('空串是合法读数', () => {
    expect(formatSample(ok(''), null).text).toBe('')
  })

  it('null 与 undefined 统一显示为占位符「—」，不拼出字面量或单位', () => {
    expect(formatPointValue(null, null)).toBe('—')
    expect(formatPointValue(null, '℃')).toBe('—')
    expect(formatPointValue(undefined, null)).toBe('—')
    expect(formatPointValue(undefined, '℃')).toBe('—')
    expect(formatPointValue(() => undefined, '℃')).toBe('—')
    expect(formatSample(ok(null), '℃').text).toBe('—')
    expect(formatSample(ok(undefined), '℃').text).toBe('—')
  })

  it('有单位时跟在值后面', () => {
    expect(formatSample(ok(1.5), 'kPa').text).toBe('1.50 kPa')
  })
})

describe('小数位', () => {
  it('⚠ 小数一律两位：现场是 32 位浮点，原样摆出来是一长串换算噪声', () => {
    expect(formatSample(ok(56.59676742553711), null).text).toBe('56.60')
  })

  it('⚠ 整数不补小数位：开关量与状态码写成 1.00 会被当成测量值', () => {
    expect(formatSample(ok(1), null).text).toBe('1')
    expect(formatSample(ok(0), null).text).toBe('0')
  })

  it('⚠ 非有限值不冒充读数', () => {
    expect(formatSample(ok(Number.NaN), null).text).toBe('NaN')
    expect(formatSample(ok(Number.POSITIVE_INFINITY), null).text).toBe(
      'Infinity',
    )
  })

  it('字符串读数原样显示，不当数字截位', () => {
    expect(formatSample(ok('1.23456'), null).text).toBe('1.23456')
  })
})

describe('质量位', () => {
  it('存疑的质量单独标出来且为 warning 级别', () => {
    const look = formatSample(
      { state: 'ok', value: 1, timestampMs: AT_MS, quality: 'uncertain' },
      null,
    )
    expect(look.badge).toBe('质量存疑')
    expect(look.intent).toBe('warning')
  })

  it('质量不可用按 danger 级别告警，值仍然摆着', () => {
    const look = formatSample(
      { state: 'ok', value: 1, timestampMs: AT_MS, quality: 'bad' },
      null,
    )
    expect([look.text, look.badge, look.intent]).toEqual([
      '1',
      '质量不可用',
      'danger',
    ])
  })
})

describe('数据源运行态的文案', () => {
  it('未接管与已断开是两档——前者去查采集器，后者去查现场', () => {
    expect(stateLook('unknown').label).not.toBe(stateLook('offline').label)
  })

  it('认不出的状态落到「未知」而不是崩掉', () => {
    expect(stateLook('燃烧中').label).toBe('未知')
  })

  it('报错文案带上归类——归类才决定去查什么', () => {
    expect(
      errorSummary({
        state: 'offline',
        point_count: 0,
        error_category: 'auth',
        error_detail: 'BadUserAccessDenied',
        leader_instance: null,
        updated_at: null,
      }),
    ).toBe('认证被拒（BadUserAccessDenied）')
  })

  it('没有错时不编一句话出来', () => {
    expect(
      errorSummary({
        state: 'online',
        point_count: 3,
        error_category: null,
        error_detail: null,
        leader_instance: 'c1',
        updated_at: null,
      }),
    ).toBeNull()
  })
})

describe('配了却没订上的点位', () => {
  const online = {
    state: 'online' as const,
    point_count: 8,
    error_category: null,
    error_detail: null,
    leader_instance: 'c1',
    updated_at: null,
  }

  it('差额如实报出来——它不会引发任何报错', () => {
    expect(missingPoints(10, online)).toBe(2)
  })

  it('对得上时不提示', () => {
    expect(missingPoints(8, online)).toBeNull()
  })

  it('没在采时不谈差额——那时候一个都没订上，说它没有意义', () => {
    expect(missingPoints(10, { ...online, state: 'offline' })).toBeNull()
  })
})

describe('陈旧读数的质量', () => {
  it.each([
    ['bad', '质量不可用', 'danger'],
    ['uncertain', '质量存疑', 'warning'],
  ] as const)('保留 %s 的质量提示与对应告警级别', (quality, label, intent) => {
    const look = formatSample(
      {
        state: 'stale',
        value: 12,
        timestampMs: AT_MS,
        quality,
        errorMessage: '数据源离线',
      },
      '℃',
      AT_MS,
    )
    expect(look.badge).toContain('陈旧')
    expect(look.badge).toContain(label)
    expect(look.intent).toBe(intent)
    expect(look.reason).toBe('数据源离线')
  })
})
