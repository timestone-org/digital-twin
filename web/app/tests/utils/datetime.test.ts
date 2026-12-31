/**
 * @fileoverview 时刻格式化：缺席、非法、合法三种入参各有确定的出参。
 */
import { describe, expect, it } from 'vitest'

import {
  formatDateTime,
  formatDay,
  formatMinuteStamp,
  formatMonthDay,
  formatElapsed,
  formatSince,
  nowStamp,
} from '@/utils/datetime'

/** 验证完整日期时间格式化。 */
describe('formatDateTime', () => {
  /** 验证空值默认返回破折号占位符。 */
  it('取值缺席时给破折号而不是空白', () => {
    expect(formatDateTime(null)).toBe('—')
  })

  /** 验证支持自定义缺省占位符。 */
  it('占位符可由调用方指定', () => {
    expect(formatDateTime(null, '从未登录')).toBe('从未登录')
  })

  /** 验证非法时间字符串返回占位符。 */
  it('非法时间给占位符而不是 Invalid Date', () => {
    expect(formatDateTime('nonsense')).toBe('—')
  })

  /** 验证合法时间字符串被正常格式化输出。 */
  it('合法时间被渲染出来', () => {
    expect(formatDateTime('2026-08-10T09:30:00.000Z')).toContain('2026')
  })
})

/** 验证日期与分钟级时间格式化。 */
describe('日期与分钟', () => {
  /** 验证分钟、完整日期及月日格式精度符合预期。 */
  it('分钟戳到分不到秒，日期戳只到日', () => {
    const at = '2026-08-10T09:30:45.000Z'
    expect(formatMinuteStamp(at)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(formatDay(at)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(formatMonthDay(at)).toMatch(/^\d{2}-\d{2}$/)
  })

  /** 验证空值与非法时间统一返回占位符。 */
  it('缺席与非法都给占位符，不给 Invalid Date', () => {
    expect(formatDay(null)).toBe('—')
    expect(formatDay(null, '未训练')).toBe('未训练')
    expect(formatMonthDay(null)).toBe('—')
    expect(formatMinuteStamp('nonsense')).toBe('—')
  })
})

/** 验证相对时间描述格式化。 */
describe('formatSince', () => {
  const now = new Date('2026-08-12T12:00:00.000Z')

  /** 验证一分钟内的时间差显示为刚刚。 */
  it('一分钟以内算「刚刚」', () => {
    expect(formatSince('2026-08-12T11:59:30.000Z', now)).toBe('刚刚')
  })

  /** 验证未来时间按刚刚处理且不出现负数。 */
  it('⚠ 未来时刻（时钟偏差）也算「刚刚」，不写负数', () => {
    expect(formatSince('2026-08-12T12:05:00.000Z', now)).toBe('刚刚')
  })

  /** 验证时间差按分钟、小时与天逐级进位。 */
  it('按分、时、天逐档进位', () => {
    expect(formatSince('2026-08-12T11:58:00.000Z', now)).toBe('2 分钟前')
    expect(formatSince('2026-08-12T09:00:00.000Z', now)).toBe('3 小时前')
    expect(formatSince('2026-08-10T12:00:00.000Z', now)).toBe('2 天前')
  })

  /** 验证非法时间输入返回占位符。 */
  it('非法时间给占位符', () => {
    expect(formatSince('nonsense', now)).toBe('—')
  })
})

/** 验证耗时格式化。 */
describe('formatElapsed', () => {
  const now = new Date('2026-08-12T12:00:00.000Z')

  /** 验证不足一分钟时仅显示秒数。 */
  it('不到一分钟给秒', () => {
    expect(formatElapsed('2026-08-12T11:59:53.000Z', now)).toBe('7s')
  })

  /** 验证超过一分钟时显示分秒并补齐两位秒数。 */
  it('过了一分钟给分秒，秒补零', () => {
    expect(formatElapsed('2026-08-12T11:57:46.000Z', now)).toBe('2m14s')
  })

  /** 验证整分钟耗时秒位显示为 00。 */
  it('刚好整分时秒位是 00 而不是空', () => {
    expect(formatElapsed('2026-08-12T11:55:00.000Z', now)).toBe('5m00s')
  })

  /** 验证未来起点耗时截断为零秒。 */
  it('未来时刻夹到 0，不写负数', () => {
    expect(formatElapsed('2026-08-12T12:00:30.000Z', now)).toBe('0s')
  })

  /** 验证无效起点时间返回占位符。 */
  it('读不出来的时刻给占位符，不给 NaN', () => {
    expect(formatElapsed('不是时刻', now)).toBe('—')
  })
})

/** 验证当前时间戳辅助函数。 */
describe('nowStamp', () => {
  /** 验证返回不早于调用前的当前 Date 实例。 */
  it('给出一个当下的 Date', () => {
    const before = Date.now()
    const at = nowStamp()

    expect(at).toBeInstanceOf(Date)
    expect(at.getTime()).toBeGreaterThanOrEqual(before)
  })
})
