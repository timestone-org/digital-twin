/** @fileoverview 验证混淆矩阵统计指标、热力强度与退化输入的计算口径。 */
import { describe, expect, it } from 'vitest'

import {
  buildMatrixStats,
  MAX_MATRIX_CLASSES,
} from '@/pages/Modeling/Canvas/scripts/matrixStats'

// 不对称混淆矩阵测试夹具
const ASYMMETRIC = [
  [5, 3],
  [1, 9],
]

/** 验证混淆矩阵各类别指标与总体准确率计算。 */
describe('每类的精确率与召回率', () => {
  /** 验证召回率按真实类别所在行计算。 */
  it('召回率按行算：这一类真实有多少行，判对了几行', () => {
    const stats = buildMatrixStats(['0', '1'], ASYMMETRIC)

    expect(stats.classes.map((one) => one.recall)).toEqual([5 / 8, 9 / 10])
  })

  /** 验证精确率按预测类别所在列计算。 */
  it('精确率按列算：判成这一类的有多少行，判对了几行', () => {
    const stats = buildMatrixStats(['0', '1'], ASYMMETRIC)

    expect(stats.classes.map((one) => one.precision)).toEqual([5 / 6, 9 / 12])
  })

  /** 验证支持度、预测总数与命中数的行列求和口径。 */
  it('行合计是支持度，列合计是被判成这一类的行数', () => {
    const stats = buildMatrixStats(['0', '1'], ASYMMETRIC)

    expect(stats.classes.map((one) => one.support)).toEqual([8, 10])
    expect(stats.classes.map((one) => one.predicted)).toEqual([6, 12])
    expect(stats.classes.map((one) => one.hit)).toEqual([5, 9])
  })

  /** 验证 F1 分数等于精确率与召回率的调和平均。 */
  it('F1 是精确率与召回率的调和平均', () => {
    const stats = buildMatrixStats(['0', '1'], ASYMMETRIC)
    const first = stats.classes[0]
    const precision = 5 / 6
    const recall = 5 / 8

    expect(first?.f1).toBeCloseTo(
      (2 * precision * recall) / (precision + recall),
      12,
    )
  })

  /** 验证真实分布占比与预测分布占比分别按行列合计计算。 */
  it('两份分布占比分开算：真实占比按行合计，预测占比按列合计', () => {
    const stats = buildMatrixStats(['0', '1'], ASYMMETRIC)

    expect(stats.classes.map((one) => one.actualShare)).toEqual([
      8 / 18,
      10 / 18,
    ])
    expect(stats.classes.map((one) => one.predictedShare)).toEqual([
      6 / 18,
      12 / 18,
    ])
  })

  /** 验证总样本数、判对数与整体准确率计算。 */
  it('总数、判对数与准确率是对角线之和除以全部', () => {
    const stats = buildMatrixStats(['0', '1'], ASYMMETRIC)

    expect(stats.total).toBe(18)
    expect(stats.correct).toBe(14)
    expect(stats.accuracy).toBe(14 / 18)
    expect(stats.issue).toBe('')
  })

  /** 验证三分类矩阵沿用行真实、列预测口径。 */
  it('三类也照样是行真实列预测', () => {
    const stats = buildMatrixStats(
      ['低', '中', '高'],
      [
        [4, 1, 0],
        [2, 6, 2],
        [0, 3, 7],
      ],
    )

    expect(stats.classes.map((one) => one.support)).toEqual([5, 10, 10])
    expect(stats.classes.map((one) => one.predicted)).toEqual([6, 10, 9])
    expect(stats.accuracy).toBe(17 / 25)
  })
})

/** 验证混淆矩阵单元格占比、热力强度与对角标记计算。 */
describe('每一格的行内占比', () => {
  /** 验证单元格占比按行内总数归一化。 */
  it('深浅按行内占比取，不按绝对计数——少数类那一行才看得见', () => {
    const stats = buildMatrixStats(
      ['0', '1'],
      [
        [3, 1],
        [50, 950],
      ],
    )

    expect(stats.cells[0]?.map((cell) => cell.share)).toEqual([3 / 4, 1 / 4])
    expect(stats.cells[1]?.map((cell) => cell.share)).toEqual([0.05, 0.95])
  })

  /** 验证对角单元格热力强度等于对应类别召回率。 */
  it('对角格的热力强度就是这一行的召回率', () => {
    const stats = buildMatrixStats(['0', '1'], ASYMMETRIC)

    expect(stats.cells[0]?.[0]?.heat).toBe(5 / 8)
    expect(stats.cells[1]?.[1]?.heat).toBe(9 / 10)
  })

  /** 验证错判单元格热力强度按全表最大错判数开方归一。 */
  it('错格的热力强度按全表最深那一格归一，最深的那格是满格', () => {
    const stats = buildMatrixStats(
      ['A', 'B', 'C'],
      [
        [90, 1, 0],
        [0, 50, 500],
        [0, 0, 100],
      ],
    )

    expect(stats.missPeak).toBe(500)
    expect(stats.cells[1]?.[2]?.heat).toBe(1)
    expect(stats.cells[0]?.[1]?.heat).toBeCloseTo(Math.sqrt(1 / 500), 12)
  })

  /** 验证少量错判格的热力强度显著低于高错判格。 */
  it('只错了 1 行的格子远比错了 500 行的格子浅', () => {
    const stats = buildMatrixStats(
      ['A', 'B', 'C'],
      [
        [90, 1, 0],
        [0, 50, 500],
        [0, 0, 100],
      ],
    )
    const one = stats.cells[0]?.[1]?.heat ?? 0
    const many = stats.cells[1]?.[2]?.heat ?? 0

    expect(many - one).toBeGreaterThan(0.9)
  })

  /** 验证错判热力强度经过开方缩放以区分小计数差异。 */
  it('小错格开平方压过一道，彼此才分得开', () => {
    const stats = buildMatrixStats(
      ['A', 'B'],
      [
        [500, 1],
        [50, 400],
      ],
    )

    expect(stats.cells[0]?.[1]?.heat).toBeCloseTo(Math.sqrt(1 / 50), 12)
    expect(stats.cells[1]?.[0]?.heat).toBe(1)
  })

  /** 验证无错判时错判峰值与错判热力强度均为零。 */
  it('一格都没判错时不除零：错格尺子是 0，所有热力强度也是 0', () => {
    const stats = buildMatrixStats(
      ['0', '1'],
      [
        [6, 0],
        [0, 4],
      ],
    )

    expect(stats.missPeak).toBe(0)
    expect(stats.cells[0]?.[1]?.heat).toBe(0)
    expect(stats.cells[1]?.[0]?.heat).toBe(0)
    expect(stats.cells[0]?.[0]?.heat).toBe(1)
  })

  /** 验证零计数单元格热力强度为零。 */
  it('计数为 0 的格子热力强度是 0，跟「有一点点」区分开', () => {
    const stats = buildMatrixStats(
      ['0', '1'],
      [
        [6, 0],
        [4, 0],
      ],
    )

    expect(stats.cells[0]?.[1]?.heat).toBe(0)
    expect(stats.cells[1]?.[1]?.heat).toBe(0)
    expect(stats.cells[1]?.[0]?.heat).toBe(1)
  })

  /** 验证对角线单元格被标记为命中项。 */
  it('对角格标出来，供另一重非颜色编码用', () => {
    const stats = buildMatrixStats(['0', '1'], ASYMMETRIC)

    expect(stats.cells.map((row) => row.map((cell) => cell.isHit))).toEqual([
      [true, false],
      [false, true],
    ])
  })
})

/** 验证退化、空值与非法输入下的混淆矩阵计算边界。 */
describe('算不出来的那些档', () => {
  /** 验证单类别矩阵的各项指标均为一。 */
  it('1×1：只有一类，全判对', () => {
    const stats = buildMatrixStats(['1'], [[7]])

    expect(stats.classes[0]?.precision).toBe(1)
    expect(stats.classes[0]?.recall).toBe(1)
    expect(stats.classes[0]?.f1).toBe(1)
    expect(stats.accuracy).toBe(1)
  })

  /** 验证空矩阵返回空结果且准确率为无定义。 */
  it('空矩阵：没有类目也不崩，准确率无定义', () => {
    const stats = buildMatrixStats([], [])

    expect(stats.issue).toBe('')
    expect(stats.classes).toEqual([])
    expect(stats.cells).toEqual([])
    expect(stats.total).toBe(0)
    expect(stats.accuracy).toBeNull()
  })

  /** 验证全零矩阵的比率类指标均为无定义。 */
  it('全零矩阵：一行都没有，四个数全部无定义而不是 0', () => {
    const stats = buildMatrixStats(
      ['0', '1'],
      [
        [0, 0],
        [0, 0],
      ],
    )

    expect(stats.total).toBe(0)
    expect(stats.accuracy).toBeNull()
    expect(stats.classes[0]).toMatchObject({
      precision: null,
      recall: null,
      f1: null,
      actualShare: null,
      predictedShare: null,
    })
    expect(stats.cells[0]?.[0]?.share).toBeNull()
  })

  /** 验证支持度为零的类别其召回率与 F1 为无定义。 */
  it('某一类一次都没出现过：召回率无定义，不给 0', () => {
    const stats = buildMatrixStats(
      ['0', '1'],
      [
        [6, 4],
        [0, 0],
      ],
    )

    expect(stats.classes[1]?.support).toBe(0)
    expect(stats.classes[1]?.recall).toBeNull()
    expect(stats.classes[1]?.precision).toBe(0)
    expect(stats.classes[1]?.f1).toBeNull()
  })

  /** 验证预测总数为零的类别其精确率与 F1 为无定义。 */
  it('某一列一次都没被判到：精确率无定义，不给 0', () => {
    const stats = buildMatrixStats(
      ['0', '1'],
      [
        [6, 0],
        [4, 0],
      ],
    )

    expect(stats.classes[1]?.predicted).toBe(0)
    expect(stats.classes[1]?.precision).toBeNull()
    expect(stats.classes[1]?.recall).toBe(0)
    expect(stats.classes[1]?.f1).toBeNull()
  })

  /** 验证精确率与召回率均为零时 F1 为无定义。 */
  it('精确率与召回率双零时 F1 的分母也是 0，照样无定义', () => {
    const stats = buildMatrixStats(
      ['0', '1'],
      [
        [0, 3],
        [4, 0],
      ],
    )

    expect(stats.classes[0]?.precision).toBe(0)
    expect(stats.classes[0]?.recall).toBe(0)
    expect(stats.classes[0]?.f1).toBeNull()
    expect(stats.accuracy).toBe(0)
  })

  /** 验证类别数量与矩阵行数不匹配时返回明确错误说明。 */
  it('类目数与矩阵行数对不上：照实报出来，不静静画一张错的', () => {
    const stats = buildMatrixStats(['0', '1', '2'], ASYMMETRIC)

    expect(stats.issue).toContain('类别数为 3')
    expect(stats.issue).toContain('矩阵行数为 2')
    expect(stats.cells).toEqual([])
    expect(stats.classes).toEqual([])
    expect(stats.accuracy).toBeNull()
  })

  /** 验证单行列数不匹配时错误说明指出具体行号。 */
  it('某一行的格数对不上：说清是第几行', () => {
    const stats = buildMatrixStats(['0', '1'], [[5, 3], [1]])

    expect(stats.issue).toContain('第 2 行')
    expect(stats.classes).toEqual([])
  })

  /** 验证矩阵含空值单元格时报告错误而非按零填补。 */
  it('某一格读不出数：报出来而不是按 0 补', () => {
    const stats = buildMatrixStats(
      ['0', '1'],
      [
        [5, 3],
        [null, 9],
      ],
    )

    expect(stats.issue).toContain('第 2 行')
    expect(stats.total).toBe(0)
  })

  /** 验证负数与非有限数值触发输入校验错误。 */
  it('负数与非有限数都不是行数', () => {
    expect(buildMatrixStats(['0'], [[-1]]).issue).not.toBe('')
    expect(buildMatrixStats(['0'], [[Number.NaN]]).issue).not.toBe('')
    expect(
      buildMatrixStats(['0'], [[Number.POSITIVE_INFINITY]]).issue,
    ).not.toBe('')
  })

  /** 验证上限类别数的方阵可正常完成统计计算。 */
  it('20 类是上限，算得出来', () => {
    const labels = Array.from({ length: MAX_MATRIX_CLASSES }, (_, index) =>
      String(index),
    )
    const matrix = labels.map((_, row) =>
      labels.map((__, column) => (row === column ? 2 : 1)),
    )
    const stats = buildMatrixStats(labels, matrix)

    expect(MAX_MATRIX_CLASSES).toBe(20)
    expect(stats.classes).toHaveLength(20)
    expect(stats.total).toBe(20 * 21)
    expect(stats.correct).toBe(40)
    expect(stats.classes[0]?.recall).toBe(2 / 21)
  })

  /** 验证超长类别名称在结果中原样保留。 */
  it('类名极长也原样带着，截断是画法的事', () => {
    const long = '1#冷冻水泵出口温度异常偏高的那一类样本'
    const stats = buildMatrixStats([long, 'b'], ASYMMETRIC)

    expect(stats.classes[0]?.label).toBe(long)
    expect(stats.labels[0]).toBe(long)
  })
})
