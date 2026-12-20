/**
 * @fileoverview 验证历史档时间轴的间隔计算、刻度文案格式化、时刻并集构建与逐行对齐规则。
 */
import { describe, expect, it } from 'vitest'

import {
  alignTo,
  buildGrid,
  labelOf,
  stepOf,
} from '../../../src/modules/bar-chart/buckets'

const MIN = 60_000 // 单分钟毫秒数
const HOUR = 3_600_000 // 单小时毫秒数
const DAY = 86_400_000 // 单天毫秒数

const BASE = new Date(2026, 2, 4, 9, 30, 0).getTime() // 基准本地时间戳

/** 验证相邻时刻最小间隔计算规则。 */
describe('相邻类目的间隔', () => {
  /** 验证混合间隔时取最小正间隔。 */
  it('取最小的那一个：混着两种桶宽时按粗的写刻度会让细的那几格重名', () => {
    expect(stepOf([0, HOUR, HOUR + MIN, 3 * HOUR])).toBe(MIN)
  })

  /** 验证不足两点或时刻重复时返回零。 */
  it('不足两个时刻、或时刻全同，都给 0 而不是无穷大', () => {
    expect(stepOf([])).toBe(0)
    expect(stepOf([BASE])).toBe(0)
    expect(stepOf([BASE, BASE])).toBe(0)
  })
})

/** 验证时间轴刻度文案按间隔与跨度选择格式。 */
describe('刻度文案', () => {
  /** 验证秒级与分钟级间隔的时间格式。 */
  it('秒级桶写到秒，分钟级写到分', () => {
    expect(labelOf(BASE, 10_000, HOUR)).toBe('09:30:00')
    expect(labelOf(BASE, 5 * MIN, HOUR)).toBe('09:30')
  })

  /** 验证跨天短间隔刻度携带日期信息。 */
  it('跨了不止一天却还按分钟走的，刻度上带日期', () => {
    expect(labelOf(BASE, HOUR, 3 * DAY)).toBe('03-04 09:30')
  })

  /** 验证日级与月级间隔的日期格式。 */
  it('日桶只写日期，月桶带上年份', () => {
    expect(labelOf(BASE, DAY, 30 * DAY)).toBe('03-04')
    expect(labelOf(BASE, 40 * DAY, 400 * DAY)).toBe('2026-03-04')
  })

  /** 验证非法时间戳输出空字符串。 */
  it('时刻不是个数时给空串，不写出一个 Invalid Date', () => {
    expect(labelOf(Number.NaN, HOUR, HOUR)).toBe('')
  })
})

/** 验证多行共享时间轴的合并与去重逻辑。 */
describe('共享时刻轴', () => {
  /** 验证多行时刻合并为升序去重轴并生成标签。 */
  it('几行的时刻取并集、升序去重，两行窗口不同也各画各的', () => {
    const grid = buildGrid([
      [
        { t: BASE, v: 1 },
        { t: BASE + HOUR, v: 2 },
      ],
      [
        { t: BASE + HOUR, v: 3 },
        { t: BASE + 2 * HOUR, v: 4 },
      ],
    ])

    expect(grid.stamps).toEqual([BASE, BASE + HOUR, BASE + 2 * HOUR])
    expect(grid.labels).toEqual(['09:30', '10:30', '11:30'])
  })

  /** 验证缺失行与非法时刻被忽略。 */
  it('缺席的行不参与并集，坏时刻整点剔掉', () => {
    const grid = buildGrid([
      undefined,
      [
        { t: BASE, v: 1 },
        { t: Number.NaN, v: 2 },
      ],
    ])

    expect(grid.stamps).toEqual([BASE])
  })

  /** 验证无有效点位时返回空时间轴。 */
  it('一个点都没有时轴是空的，而不是凭空造一格', () => {
    expect(buildGrid([undefined, []])).toEqual({ stamps: [], labels: [] })
  })
})

/** 验证数据点按共享时间轴逐行对齐的行为。 */
describe('逐行对齐', () => {
  /** 验证缺失时刻填充null而非零。 */
  it('缺格补 null 而不是 0：柱图上 0 是一个真读数', () => {
    expect(
      alignTo([BASE, BASE + HOUR, BASE + 2 * HOUR], [{ t: BASE + HOUR, v: 5 }]),
    ).toEqual([null, 5, null])
  })

  /** 验证非有限数值读数按缺失处理。 */
  it('非数值的读数按缺格处理，不把字符串塞进值轴', () => {
    expect(alignTo([BASE], [{ t: BASE, v: 'off' }])).toEqual([null])
    expect(alignTo([BASE], [{ t: BASE, v: Number.POSITIVE_INFINITY }])).toEqual(
      [null],
    )
  })

  /** 验证重复时刻保留后出现的读数。 */
  it('同一时刻出现两次时留后一条，那是补齐的那一条', () => {
    expect(
      alignTo(
        [BASE],
        [
          { t: BASE, v: 1 },
          { t: BASE, v: 9 },
        ],
      ),
    ).toEqual([9])
  })

  /** 验证缺失整行时返回等长null数组。 */
  it('这一行整个缺席时给一整行 null，不给一个空数组', () => {
    expect(alignTo([BASE, BASE + HOUR], undefined)).toEqual([null, null])
  })
})
