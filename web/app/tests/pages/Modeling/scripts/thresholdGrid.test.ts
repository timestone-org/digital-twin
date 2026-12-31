/** @fileoverview 阈值网格排序、默认停靠、混淆矩阵指标与参考值偏移文案契约。 */
import { describe, expect, it } from 'vitest'

import {
  buildThresholdGrid,
  standAt,
} from '@/pages/Modeling/Canvas/scripts/thresholdGrid'

// 按阈值降序排列的样本网格项
const ITEMS = [
  { name: '0.900', threshold: 0.9, tp: 1, fp: 0, tn: 2, fn: 1, value: 2 / 3 },
  { name: '0.800', threshold: 0.8, tp: 1, fp: 1, tn: 1, fn: 1, value: 0.5 },
  { name: '0.400', threshold: 0.4, tp: 2, fp: 1, tn: 1, fn: 0, value: 0.8 },
  { name: '0.100', threshold: 0.1, tp: 2, fp: 2, tn: 0, fn: 0, value: 2 / 3 },
]

const TRAINED = 0.8 // 评估参考阈值

// 测试用阈值网格输入
const GRID = {
  label: '',
  unit: '',
  score_kind: '',
  baseline: TRAINED,
  items: ITEMS,
}

/**
 * 基于测试夹具构造阈值网格。
 * @param baseline 评估参考阈值
 */
function built(baseline: number | null = TRAINED) {
  return buildThresholdGrid({ ...GRID, baseline }, baseline)
}

/**
 * 读取指定档位下目标指标卡片的数值。
 * @param seat 网格档位索引
 * @param key 指标标识
 */
function valueOf(seat: number, key: string): number | null {
  const found = standAt(built(), seat).cards.find((card) => card.key === key)
  return found?.value ?? null
}

/** 验证阈值网格的排序、停靠位置与异常档位处理规则。 */
describe('网格排成滑杆能查的表', () => {
  /** 验证网格档位按阈值升序排列。 */
  it('按阈值从低到高排：往右推就是把门槛抬高', () => {
    expect(built().rows.map((row) => row.threshold)).toEqual([
      0.1, 0.4, 0.8, 0.9,
    ])
  })

  /** 验证存在精确匹配时默认停靠在参考阈值档位。 */
  it('默认停在打分时用的那一档，而不是最中间或第一档', () => {
    const grid = built()

    expect(grid.trainedSeat).toBe(2)
    expect(grid.rows[grid.trainedSeat]?.text).toBe('0.800')
    expect(grid.isExact).toBe(true)
  })

  /** 验证参考阈值未命中时就近停靠并标记为非精确匹配。 */
  it('打分那个阈值没被抽中时就近停，并且不谎称正好是它', () => {
    const grid = built(0.85)

    expect(grid.rows[grid.trainedSeat]?.text).toBe('0.800')
    expect(grid.isExact).toBe(false)
  })

  /** 验证参考阈值缺失时停靠在最高档并说明原因。 */
  it('一行都没判成正类时停在最高那一档，并照实说', () => {
    const grid = built(null)

    expect(grid.trainedSeat).toBe(3)
    expect(standAt(grid, 3).offset).toContain('未预测出正类样本')
  })

  /** 验证混淆矩阵计数不完整的档位会被剔除。 */
  it('四格缺一个整数的那一档整档不要，不补 0', () => {
    const broken = {
      ...GRID,
      items: [...ITEMS, { name: '0.700', threshold: 0.7, tp: 1, fp: 0, tn: 1 }],
    }

    expect(buildThresholdGrid(broken, TRAINED).rows).toHaveLength(4)
  })

  /** 验证空网格返回空档位与空指标提示。 */
  it('一档都没有时表是空的，站上去也不编数', () => {
    const empty = buildThresholdGrid({ ...GRID, items: [] }, TRAINED)

    expect(empty.rows).toEqual([])
    expect(standAt(empty, 0).summary).toBe('暂无可用阈值')
    expect(standAt(empty, 0).cards).toEqual([])
  })

  /** 验证越界索引返回空混淆矩阵。 */
  it('拖到表外时不画一张假矩阵', () => {
    expect(standAt(built(), 9).matrix).toEqual([])
  })
})

/** 验证选定档位的混淆矩阵、分类指标及除零处理规则。 */
describe('站定一档：混淆矩阵与四个指标', () => {
  /** 验证默认档位输出正确的混淆矩阵结构与标签。 */
  it('默认那一档的矩阵是 (tp, fn) / (fp, tn) 四格，行是真实、列是判成', () => {
    const stand = standAt(built(), 2)

    expect(stand.labels).toEqual(['正类', '负类'])
    expect(stand.matrix).toEqual([
      [1, 1],
      [1, 1],
    ])
  })

  /** 验证默认档位四项分类指标数值。 */
  it.each([
    ['accuracy', 0.5],
    ['precision', 0.5],
    ['recall', 0.5],
    ['f1', 0.5],
  ])('默认那一档的 %s 是 %s', (key, want) => {
    expect(valueOf(2, key)).toBe(want)
  })

  /** 验证最低阈值档位的矩阵与召回率、准确率、F1 数值。 */
  it('拖到最低那一档：全判正类，召回率满、准确率掉到 0.5', () => {
    const stand = standAt(built(), 0)

    expect(stand.matrix).toEqual([
      [2, 0],
      [2, 0],
    ])
    expect(valueOf(0, 'recall')).toBe(1)
    expect(valueOf(0, 'accuracy')).toBe(0.5)
    expect(valueOf(0, 'f1')).toBeCloseTo(2 / 3, 12)
  })

  /** 验证最高阈值档位的精确率、召回率与准确率数值。 */
  it('拖到最高那一档：只判中一行，精确率满而召回率掉一半', () => {
    expect(valueOf(3, 'precision')).toBe(1)
    expect(valueOf(3, 'recall')).toBe(0.5)
    expect(valueOf(3, 'accuracy')).toBe(0.75)
  })

  /** 验证各档位计算得到的 F1 与夹具给定值一致。 */
  it.each([0, 1, 2, 3])('第 %s 档的 F1 与后端那一档给的数相等', (seat) => {
    const rows = built().rows
    const row = rows[seat]
    const want = ITEMS.find((item) => item.threshold === row?.threshold)?.value

    expect(valueOf(seat, 'f1')).toBeCloseTo(want ?? -1, 12)
  })

  /**
   * 计算单档混淆矩阵计数对应的分类指标映射表。
   * @param counts 混淆矩阵四格计数
   */
  function metricsOf(counts: {
    tp: number
    fp: number
    tn: number
    fn: number
  }): Map<string, number | null> {
    const one = { ...GRID, items: [{ name: '1.000', threshold: 1, ...counts }] }
    const stand = standAt(buildThresholdGrid(one, 1), 0)
    return new Map(stand.cards.map((card) => [card.key, card.value]))
  }

  /** 验证全部预测为负类时精确率与 F1 返回空值。 */
  it('全判负类时精确率与 F1 双双无定义，与同屏分类指标卡对齐', () => {
    const cards = metricsOf({ tp: 0, fp: 0, tn: 2, fn: 2 })

    expect(cards.get('precision')).toBeNull()
    expect(cards.get('recall')).toBe(0)
    expect(cards.get('f1')).toBeNull()
    expect(cards.get('accuracy')).toBe(0.5)
  })

  /** 验证精确率与召回率均为零时 F1 返回空值。 */
  it('预测正类全错且 P=0、R=0 时 F1 无定义而非 0', () => {
    const cards = metricsOf({ tp: 0, fp: 2, tn: 0, fn: 2 })

    expect(cards.get('precision')).toBe(0)
    expect(cards.get('recall')).toBe(0)
    expect(cards.get('f1')).toBeNull()
    expect(cards.get('accuracy')).toBe(0)
  })

  /** 验证无真实正类时召回率与 F1 返回空值。 */
  it('连一个真正类都没有时召回率与 F1 双双无定义，不是 0', () => {
    const cards = metricsOf({ tp: 0, fp: 0, tn: 4, fn: 0 })

    expect(cards.get('recall')).toBeNull()
    expect(cards.get('f1')).toBeNull()
    expect(cards.get('accuracy')).toBe(1)
  })

  /** 验证档位摘要包含样本总数及绝对计数。 */
  it('图下那行结论带绝对行数，不只有比率', () => {
    expect(standAt(built(), 2).summary).toBe(
      '阈值为 0.800。共 4 个样本，分类正确 2 个，预测为正类 2 个。',
    )
  })
})

/** 验证当前阈值相对于评估参考阈值的说明文案。 */
describe('离打分那一刀有多远', () => {
  /** 验证停靠在参考阈值时准确说明参考值含义。 */
  it('停在原处时说停在原处，并且不把反推值说成用户配的超参', () => {
    const text = standAt(built(), 2).offset

    expect(text).toBe(
      '评估时预测为正类的最低概率为 0.8。当前阈值与评估参考值一致，四项指标均来自本次评估结果。',
    )
    expect(text).not.toContain('打分时用的是')
  })

  /** 验证高于参考阈值时提示预测正类通常减少。 */
  it('往右推：门槛高了，判成正类的更少', () => {
    const text = standAt(built(), 3).offset

    expect(text).toContain('高 0.1')
    expect(text).toContain('预测为正类的样本通常越少')
  })

  /** 验证低于参考阈值时提示预测正类通常增多。 */
  it('往左推：门槛低了，判成正类的更多', () => {
    const text = standAt(built(), 0).offset

    expect(text).toContain('低 0.7')
    expect(text).toContain('预测为正类的样本通常越多')
  })
})
