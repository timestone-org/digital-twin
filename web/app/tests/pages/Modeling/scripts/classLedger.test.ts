/** @fileoverview 验证逐类分类总账的最常错判提取、列排序与无定义值置后行为。 */
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_LEDGER_SORT,
  buildClassLedger,
  sortLedger,
} from '@/pages/Modeling/Canvas/scripts/classLedger'
import { buildMatrixStats } from '@/pages/Modeling/Canvas/scripts/matrixStats'

const LABELS = ['A', 'B', 'C'] // 示例类别标签列表
// 示例混淆矩阵计数
const MATRIX = [
  [40, 3, 7],
  [0, 20, 0],
  [5, 1, 30],
]

/**
 * 根据类别标签与混淆矩阵构建分类总账行。
 * @param labels 类别标签列表
 * @param matrix 混淆矩阵计数
 */
function ledgerOf(
  labels: readonly string[],
  matrix: readonly (readonly number[])[],
) {
  return buildClassLedger(buildMatrixStats(labels, matrix))
}

/** 验证逐类总账行字段计算规则。 */
describe('每类一行', () => {
  /** 验证最常错判类别取自非对角线最大计数列。 */
  it('最常错判成认的是这一行最深的那一格，不是最后一格', () => {
    const rows = ledgerOf(LABELS, MATRIX)

    expect(rows.map((row) => row.missLabel)).toEqual(['C', '', 'A'])
    expect(rows.map((row) => row.missCount)).toEqual([7, 0, 5])
  })

  /** 验证对角线正确预测数不计入错判统计。 */
  it('对角格再多也不算错判', () => {
    const rows = ledgerOf(
      ['A', 'B'],
      [
        [900, 2],
        [1, 3],
      ],
    )

    expect(rows[0]?.missLabel).toBe('B')
    expect(rows[0]?.missCount).toBe(2)
  })

  /** 验证错判计数并列时稳定选取靠前类别。 */
  it('并列时取靠前的那一格，不跟着列序抖', () => {
    const rows = ledgerOf(
      ['A', 'B', 'C'],
      [
        [10, 4, 4],
        [0, 9, 0],
        [0, 0, 9],
      ],
    )

    expect(rows[0]?.missLabel).toBe('B')
  })

  /** 验证输出保留矩阵行序并携带支持度与 F1。 */
  it('行序就是矩阵的行序，支持度与 F1 原样带出来', () => {
    const rows = ledgerOf(LABELS, MATRIX)

    expect(rows.map((row) => row.label)).toEqual(['A', 'B', 'C'])
    expect(rows.map((row) => row.support)).toEqual([50, 20, 36])
    expect(rows[1]?.f1).toBeCloseTo((2 * (20 / 24) * 1) / (20 / 24 + 1), 6)
  })
})

/** 验证总账按不同列排序及不可变性。 */
describe('重排', () => {
  /** 验证默认排序按 F1 升序将最弱类别置于顶部。 */
  it('默认序把最弱的一类排在最上面', () => {
    const rows = sortLedger(ledgerOf(LABELS, MATRIX), DEFAULT_LEDGER_SORT)

    expect(rows.map((row) => row.label)).toEqual(['C', 'A', 'B'])
  })

  /** 验证 F1 降序将最强类别置于顶部。 */
  it('掉个头就是最强的排最上面', () => {
    const rows = sortLedger(ledgerOf(LABELS, MATRIX), {
      key: 'f1',
      desc: true,
    })

    expect(rows.map((row) => row.label)).toEqual(['B', 'A', 'C'])
  })

  /** 验证按支持度降序依据样本行数排列。 */
  it('按支持度排的是行数，不是 F1', () => {
    const rows = sortLedger(ledgerOf(LABELS, MATRIX), {
      key: 'support',
      desc: true,
    })

    expect(rows.map((row) => row.label)).toEqual(['A', 'C', 'B'])
  })

  /** 验证按错判样本数降序排列。 */
  it('按最常错判的行数排', () => {
    const rows = sortLedger(ledgerOf(LABELS, MATRIX), {
      key: 'miss',
      desc: true,
    })

    expect(rows.map((row) => row.label)).toEqual(['A', 'C', 'B'])
  })

  /** 验证无定义 F1 在升降序中始终排在末尾。 */
  it('F1 无定义的排在最后，掉个头也还在最后', () => {
    const rows = ledgerOf(
      ['A', 'B'],
      [
        [8, 0],
        [0, 0],
      ],
    )
    const up = sortLedger(rows, { key: 'f1', desc: false })
    const down = sortLedger(rows, { key: 'f1', desc: true })

    expect(rows[1]?.f1).toBeNull()
    expect(up.map((row) => row.label)).toEqual(['A', 'B'])
    expect(down.map((row) => row.label)).toEqual(['A', 'B'])
  })

  /** 验证未知排序键保持输入顺序不变。 */
  it('认不出的排序键原样返回，不抛也不乱序', () => {
    const rows = ledgerOf(LABELS, MATRIX)

    expect(
      sortLedger(rows, { key: 'label', desc: false }).map((row) => row.label),
    ).toEqual(['A', 'B', 'C'])
  })

  /** 验证排序返回新数组且不修改原列表顺序。 */
  it('重排不动原来那份', () => {
    const rows = ledgerOf(LABELS, MATRIX)

    sortLedger(rows, { key: 'support', desc: true })

    expect(rows.map((row) => row.label)).toEqual(['A', 'B', 'C'])
  })
})
