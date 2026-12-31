/** @fileoverview 验证按时刻分格数据的识别、时间单位横轴换算与退化输入处理。 */
import { describe, expect, it } from 'vitest'

import {
  buildDrift,
  isDrift,
} from '@/pages/Modeling/Canvas/scripts/driftSeries'

const SECOND = 1000 // 一秒毫秒数
const MINUTE = 60 * SECOND // 一分钟毫秒数
const HOUR = 60 * MINUTE // 一小时毫秒数
const DAY = 24 * HOUR // 一天毫秒数
const SINCE = Date.UTC(2026, 0, 1, 0, 0) // 示例起始时间戳

/**
 * 构造按时刻分格的示例数据载荷。
 * @param step 单格时间跨度毫秒数
 * @param count 分格数量
 */
function driftOf(step: number, count: number): Record<string, unknown> {
  return {
    items: Array.from({ length: count }, (_, seat) => ({
      name: `第 ${seat} 格`,
      value: seat,
      count: 12,
      since: SINCE + seat * step,
      until: SINCE + (seat + 1) * step,
    })),
  }
}

/** 验证时序分格数据识别规则。 */
describe('认不认得出', () => {
  /** 验证包含起止时刻与数值的条目被识别为时序分格。 */
  it('逐项带得出时刻与值就是这一档', () => {
    expect(isDrift(driftOf(HOUR, 3))).toBe(true)
  })

  /** 验证空条目或缺少条目字段的对象不被识别。 */
  it('一项都没有的块不是这一档', () => {
    expect(isDrift({ items: [] })).toBe(false)
    expect(isDrift({})).toBe(false)
  })

  /** 验证不含时刻信息的普通条目不被识别且构建返回空值。 */
  it('逐折分数那种只有名字与值的块不是这一档', () => {
    const folds = { items: [{ name: '第 1 折', value: 0.9 }] }

    expect(isDrift(folds)).toBe(false)
    expect(buildDrift(folds, '逐折分数')).toBeNull()
  })
})

/** 验证横轴单位随时间跨度自适应换算。 */
describe('横轴的单位跟着整段跨度走', () => {
  /**
   * 构建分格序列并返回横轴标签文本。
   * @param step 单格时间跨度毫秒数
   * @param count 分格数量
   */
  function labelOf(step: number, count: number): string {
    return buildDrift(driftOf(step, count), '残差随时间')?.xLabel ?? ''
  }

  /** 验证不同跨度分别匹配秒、分钟、小时与天单位。 */
  it('跨了几分钟按分钟，跨了几小时按小时，跨了几天按天', () => {
    expect(labelOf(SECOND, 30)).toContain('的秒数')
    expect(labelOf(MINUTE, 30)).toContain('的分钟数')
    expect(labelOf(HOUR, 12)).toContain('的小时数')
    expect(labelOf(DAY, 7)).toContain('的天数')
  })

  /** 验证横轴坐标使用相对起点的单位偏移量。 */
  it('横轴的数是距起点的第几个单位，不是毫秒时间戳', () => {
    const view = buildDrift(driftOf(HOUR, 3), '残差随时间')

    expect(view?.series[0]?.points).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ])
  })

  /** 验证轴名与说明文案包含起点日期与格数。 */
  it('起点写在轴名与图下那句里，一格数也一并说清', () => {
    const view = buildDrift(driftOf(HOUR, 3), '残差随时间')

    expect(view?.note).toContain('3 格，每格一个均值')
    expect(view?.xLabel).toContain('2026-01-01')
  })
})

/** 验证异常或退化时序分格输入的容错行为。 */
describe('退化输入', () => {
  /** 验证缺失时刻或数值的分格被跳过而不补零。 */
  it('时刻或值读不出来的那一格不画，也不折成 0', () => {
    const view = buildDrift(
      {
        items: [
          { name: 'a', value: 1, since: SINCE },
          { name: 'b', value: null, since: SINCE + HOUR },
          { name: 'c', value: 3, since: null },
          { name: 'd', value: 4, since: SINCE + 3 * HOUR },
        ],
      },
      '残差随时间',
    )

    expect(view?.series[0]?.points).toEqual([
      [0, 1],
      [3, 4],
    ])
  })

  /** 验证全部条目均不可解析时返回空值。 */
  it('一格都读不出来时给 null：那时该退回原来的横条画法', () => {
    expect(buildDrift({ items: [{ since: 'x', value: 1 }] }, '名')).toBeNull()
  })

  /** 验证单格数据采用最细时间单位且不触发除零。 */
  it('只有一格时用最细的那一档，不除以零', () => {
    const view = buildDrift(driftOf(HOUR, 1), '残差随时间')

    expect(view?.series[0]?.points).toEqual([[0, 0]])
    expect(view?.xLabel).toContain('的秒数')
  })
})
