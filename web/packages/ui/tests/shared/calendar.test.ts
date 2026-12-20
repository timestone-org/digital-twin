/** @fileoverview 验证日历面板的本地时解析拼接、月格排布、日期夹取与时分选项契约。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  clampLocal,
  cursorOf,
  currentCursor,
  hourOptions,
  isDaySelectable,
  joinLocalMinute,
  minuteOptions,
  monthCells,
  shiftMonth,
  splitLocalMinute,
} from '../../src/shared/calendar'

const AUGUST = { year: 2026, month: 8 } // 基准测试年月

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

/** 验证本地分钟字符串的拆分与拼接行为。 */
describe('splitLocalMinute / joinLocalMinute', () => {
  /** 验证合法分钟字符串可双向无损转换。 */
  it('拆得开也拼得回去', () => {
    const parts = splitLocalMinute('2026-08-12T10:55')
    expect(parts).toEqual({
      year: 2026,
      month: 8,
      day: 12,
      hour: 10,
      minute: 55,
    })
    expect(joinLocalMinute({ ...AUGUST, day: 12, hour: 10, minute: 55 })).toBe(
      '2026-08-12T10:55',
    )
  })

  /** 验证非法格式字符串解析返回 null。 */
  it.each(['', '2026-08-12', '2026-08-12T10', 'abc'])(
    '形状不对（%s）时给 null',
    (raw) => {
      expect(splitLocalMinute(raw)).toBeNull()
    },
  )

  /** 验证越界日期自动归一化到合法月份。 */
  it('日期溢出时归一到下个月，而不是造出 2 月 31 日', () => {
    expect(
      joinLocalMinute({ year: 2026, month: 2, day: 31, hour: 0, minute: 0 }),
    ).toBe('2026-03-03T00:00')
  })

  /** 验证单数字段补零且年份保持四位。 */
  it('补零补到位，年份四位', () => {
    expect(
      joinLocalMinute({ year: 2026, month: 1, day: 2, hour: 3, minute: 4 }),
    ).toBe('2026-01-02T03:04')
  })
})

/** 验证年月游标的提取、当前值获取与翻月计算。 */
describe('cursorOf / currentCursor / shiftMonth', () => {
  /** 验证提取字符串所属年月，空串返回 null。 */
  it('取值所在的年月；没有取值给 null', () => {
    expect(cursorOf('2026-08-12T10:55')).toEqual(AUGUST)
    expect(cursorOf('')).toBeNull()
  })

  /** 验证当前年月游标基于本地时区计算。 */
  it('当前年月按本地时区算', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-12T02:55:00.000Z'))
    vi.stubEnv('TZ', 'UTC')
    expect(currentCursor()).toEqual(AUGUST)
  })

  /** 验证跨年翻月时正确进位与退位。 */
  it('翻月跨年', () => {
    expect(shiftMonth({ year: 2026, month: 1 }, -1)).toEqual({
      year: 2025,
      month: 12,
    })
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({
      year: 2027,
      month: 1,
    })
  })
})

/** 验证月历网格的单元格数量、起始对齐、天数与键唯一性。 */
describe('monthCells', () => {
  /** 验证单元格总数为 7 的整数倍。 */
  it('格子数是 7 的整数倍，方便直接铺成网格', () => {
    expect(monthCells(AUGUST).length % 7).toBe(0)
  })

  /** 验证月历按周一起头并在月初填充前置空位。 */
  it('周一起头：2026 年 8 月 1 日是周六，前面补 5 个空位', () => {
    const cells = monthCells(AUGUST)
    expect(cells.slice(0, 5).map((cell) => cell.day)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ])
    expect(cells[5]?.day).toBe(1)
  })

  /** 验证各月天数正确且区分闰年与平年二月。 */
  it('该有多少天就有多少天，二月按闰年算', () => {
    /**
     * 统计指定月份网格中的有效日期数。
     * @param cursor 目标年月游标
     */
    const days = (cursor: { year: number; month: number }): number =>
      monthCells(cursor).filter((cell) => cell.day !== null).length
    expect(days(AUGUST)).toBe(31)
    expect(days({ year: 2026, month: 2 })).toBe(28)
    expect(days({ year: 2024, month: 2 })).toBe(29)
  })

  /** 验证月历所有单元格键互不重复。 */
  it('每个格子的 key 唯一——补位格与日子混在同一列，下标做 key 会串行', () => {
    const keys = monthCells(AUGUST).map((cell) => cell.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

/** 验证本地分钟取值在上下界内的夹取契约。 */
describe('clampLocal', () => {
  /** 验证位于上下界内的值保持不变。 */
  it('界内原样放行', () => {
    expect(
      clampLocal('2026-08-12T10:00', '2026-08-01T00:00', '2026-08-31T23:59'),
    ).toBe('2026-08-12T10:00')
  })

  /** 验证超出边界的值被夹取至对应边界。 */
  it('低于下界抬到下界，高于上界压到上界', () => {
    expect(clampLocal('2026-07-01T10:00', '2026-08-01T00:00', '')).toBe(
      '2026-08-01T00:00',
    )
    expect(clampLocal('2026-09-01T10:00', '', '2026-08-31T23:59')).toBe(
      '2026-08-31T23:59',
    )
  })

  /** 验证空边界字符串表示不设限。 */
  it('空串表示不限，两端都空就是不夹', () => {
    expect(clampLocal('2026-08-12T10:00', '', '')).toBe('2026-08-12T10:00')
  })

  /** 验证空值输入不被填充为边界值。 */
  it('没有取值时不凭空造一个', () => {
    expect(clampLocal('', '2026-08-01T00:00', '')).toBe('')
  })
})

/** 验证单日可选性判定的边界契约。 */
describe('isDaySelectable', () => {
  /** 验证整天都在上下界之外的日期不可选。 */
  it('整天都在界外才禁用', () => {
    expect(isDaySelectable(AUGUST, 10, '2026-08-12T08:00', '')).toBe(false)
    expect(isDaySelectable(AUGUST, 20, '', '2026-08-12T08:00')).toBe(false)
  })

  /** 验证下界当天仍可选。 */
  it('下界当天只要还剩一分钟就可选', () => {
    expect(isDaySelectable(AUGUST, 12, '2026-08-12T23:59', '')).toBe(true)
  })

  /** 验证上界当天仍可选。 */
  it('上界当天同理', () => {
    expect(isDaySelectable(AUGUST, 12, '', '2026-08-12T00:00')).toBe(true)
  })

  /** 验证无边界限制时所有日期可选。 */
  it('没有上下界时哪天都可选', () => {
    expect(isDaySelectable(AUGUST, 1, '', '')).toBe(true)
  })
})

/** 验证小时与分钟下拉选项列表的生成契约。 */
describe('时分选项', () => {
  /** 验证小时与分钟选项数量及补零标签格式。 */
  it('小时 24 个、分钟 60 个，都补零显示', () => {
    expect(hourOptions()).toHaveLength(24)
    expect(minuteOptions()).toHaveLength(60)
    expect(hourOptions()[9]).toEqual({ value: '9', label: '09' })
    expect(minuteOptions()[59]).toEqual({ value: '59', label: '59' })
  })
})
