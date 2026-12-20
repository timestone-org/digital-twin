/** @fileoverview 验证 UTC RFC3339 与本地分钟字符串之间的双向换算及展示格式化契约。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  formatLocalMinute,
  fromLocalMinuteInput,
  toLocalMinuteInput,
} from '../../src/shared/datetime'

const SHANGHAI = 'Asia/Shanghai' // 东八区测试时区
const NEW_YORK = 'America/New_York' // 西四区夏令时测试时区

/**
 * 在指定时区环境变量下执行回调并返回结果。
 * @param zone 临时设置的时区标识
 * @param read 待执行的取值回调
 */
function inZone<T>(zone: string, read: () => T): T {
  vi.stubEnv('TZ', zone)
  return read()
}

afterEach(() => {
  vi.unstubAllEnvs()
})

/** 验证 UTC 时间戳转换为本地分钟输入框字符串的行为。 */
describe('toLocalMinuteInput', () => {
  /** 验证 UTC 时刻按指定本地时区输出。 */
  it('UTC 时刻按本地时区显示', () => {
    const iso = '2026-08-12T02:55:00.000Z'
    expect(inZone(SHANGHAI, () => toLocalMinuteInput(iso))).toBe(
      '2026-08-12T10:55',
    )
    expect(inZone('UTC', () => toLocalMinuteInput(iso))).toBe(
      '2026-08-12T02:55',
    )
  })

  /** 验证跨日时区换算后日期相应前移。 */
  it('本地时区落在前一天时日期跟着退', () => {
    expect(
      inZone(NEW_YORK, () => toLocalMinuteInput('2026-08-12T02:55:00.000Z')),
    ).toBe('2026-08-11T22:55')
  })

  /** 验证输出结果截断秒与毫秒仅保留至分钟。 */
  it('秒与毫秒被截掉，只到分钟', () => {
    expect(
      inZone('UTC', () => toLocalMinuteInput('2026-08-12T02:55:47.123Z')),
    ).toBe('2026-08-12T02:55')
  })

  /** 验证不足四位的年份会前置补零。 */
  it('四位年份不足时补零', () => {
    expect(
      inZone('UTC', () => toLocalMinuteInput('0999-01-02T03:04:00.000Z')),
    ).toBe('0999-01-02T03:04')
  })

  /** 验证空字符串与非法时间文本返回空字符串。 */
  it('空串与解析不出的时刻都给空串', () => {
    expect(inZone('UTC', () => toLocalMinuteInput(''))).toBe('')
    expect(inZone('UTC', () => toLocalMinuteInput('不是时刻'))).toBe('')
  })
})

/** 验证本地分钟输入字符串转换为 UTC RFC3339 的行为。 */
describe('fromLocalMinuteInput', () => {
  /** 验证本地输入按指定时区换算为 UTC 时间。 */
  it('本地时的输入换成 UTC RFC3339', () => {
    expect(
      inZone(SHANGHAI, () => fromLocalMinuteInput('2026-08-12T10:55')),
    ).toBe('2026-08-12T02:55:00.000Z')
    expect(inZone('UTC', () => fromLocalMinuteInput('2026-08-12T10:55'))).toBe(
      '2026-08-12T10:55:00.000Z',
    )
  })

  /** 验证跨日西时区输入换算后日期相应后移。 */
  it('本地时早于 UTC 时日期跟着进', () => {
    expect(
      inZone(NEW_YORK, () => fromLocalMinuteInput('2026-08-11T22:55')),
    ).toBe('2026-08-12T02:55:00.000Z')
  })

  /** 验证非法格式输入返回空字符串。 */
  it.each([
    ['空串', ''],
    ['带秒', '2026-08-12T10:55:30'],
    ['缺分钟', '2026-08-12T10'],
    ['带时区后缀', '2026-08-12T10:55Z'],
    ['纯文本', 'abc'],
  ])('形状不合法（%s）时给空串', (_name, raw) => {
    expect(inZone(SHANGHAI, () => fromLocalMinuteInput(raw))).toBe('')
  })

  /** 验证格式正确但字段越界的输入返回空字符串。 */
  it.each(['2026-13-01T10:55', '2026-08-32T10:55', '2026-08-12T10:60'])(
    '形状对但取值越界（%s）时给空串',
    (raw) => {
      expect(inZone('UTC', () => fromLocalMinuteInput(raw))).toBe('')
    },
  )

  /** 验证正反两个方向的合法转换可无损往返。 */
  it('两个方向都能原样往返', () => {
    const iso = '2026-01-01T16:00:00.000Z'
    expect(
      inZone(SHANGHAI, () => fromLocalMinuteInput(toLocalMinuteInput(iso))),
    ).toBe(iso)
    const local = '2026-01-02T00:00'
    expect(
      inZone(SHANGHAI, () => toLocalMinuteInput(fromLocalMinuteInput(local))),
    ).toBe(local)
  })
})

/** 验证毫秒时间戳按本地时区格式化为展示文本的行为。 */
describe('formatLocalMinute', () => {
  /** 验证合法时间戳渲染为本地年月日时分格式。 */
  it('毫秒时间戳按本地时区渲染成年月日时分', () => {
    const epochMs = Date.UTC(2026, 7, 12, 2, 55)
    expect(inZone(SHANGHAI, () => formatLocalMinute(epochMs))).toBe(
      '2026-08-12 10:55',
    )
    expect(inZone('UTC', () => formatLocalMinute(epochMs))).toBe(
      '2026-08-12 02:55',
    )
  })

  /** 验证非有限时间戳返回空字符串。 */
  it('非有限的时间戳给空串而不是 NaN 字样', () => {
    expect(inZone('UTC', () => formatLocalMinute(Number.NaN))).toBe('')
    expect(
      inZone('UTC', () => formatLocalMinute(Number.POSITIVE_INFINITY)),
    ).toBe('')
  })
})
