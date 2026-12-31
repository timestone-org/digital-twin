/**
 * @fileoverview 验证基于混淆矩阵与精确率、召回率反查正类标签的行为。
 */
import { describe, expect, it } from 'vitest'

import { buildMatrixStats } from '@/pages/Modeling/Canvas/scripts/matrixStats'
import { positiveClassOf } from '@/pages/Modeling/Canvas/scripts/positiveClass'

// 非对称二分类示例混淆矩阵
const ASYMMETRIC = [
  [5, 3],
  [1, 9],
]

/**
 * 由标签与混淆矩阵计算各类别统计项。
 * @param labels 类别标签列表
 * @param matrix 混淆矩阵二维数组
 */
function classesOf(
  labels: string[],
  matrix: (number | null)[][],
): ReturnType<typeof buildMatrixStats>['classes'] {
  return buildMatrixStats(labels, matrix).classes
}

const TWO = classesOf(['0', '1'], ASYMMETRIC) // 二分类示例类别统计结果

/** 正类反查测试组。 */
describe('正类反查', () => {
  /** 验证精确率与召回率匹配第二类时识别该类为正类。 */
  it('报上来的精确率与召回率对上哪一类，正类就是哪一类', () => {
    const found = positiveClassOf(TWO, [
      ['precision', 9 / 12],
      ['recall', 9 / 10],
    ])

    expect(found).toEqual({ kind: 'found', label: '1' })
  })

  /** 验证精确率与召回率匹配第一类时同样正确识别。 */
  it('换一组数就对到另一类去，不是永远认第二类', () => {
    const found = positiveClassOf(TWO, [
      ['precision', 5 / 6],
      ['recall', 5 / 8],
    ])

    expect(found).toEqual({ kind: 'found', label: '0' })
  })

  /** 验证精确率与召回率均无定义时判为正类缺席。 */
  it('精确率与召回率双双无定义时判成「正类不在这份测试集里」', () => {
    const only = classesOf(['0'], [[6]])

    expect(
      positiveClassOf(only, [
        ['precision', null],
        ['recall', null],
      ]),
    ).toEqual({ kind: 'absent', label: '' })
  })

  /** 验证仅含单一类别时直接返回该类别。 */
  it('只有一类时那一类就是正类', () => {
    const only = classesOf(['1'], [[7]])

    expect(
      positiveClassOf(only, [
        ['precision', 1],
        ['recall', 1],
      ]),
    ).toEqual({ kind: 'found', label: '1' })
  })

  /** 验证两类指标完全相同时返回歧义结果。 */
  it('两类的精确率与召回率一模一样时说不知道，不硬挑一个', () => {
    const tie = classesOf(
      ['0', '1'],
      [
        [5, 3],
        [3, 5],
      ],
    )

    expect(
      positiveClassOf(tie, [
        ['precision', 0.625],
        ['recall', 0.625],
      ]),
    ).toEqual({ kind: 'ambiguous', label: '' })
  })

  /** 验证所有类别均不匹配指标时返回歧义结果。 */
  it('一个类都对不上时说不知道', () => {
    expect(
      positiveClassOf(TWO, [
        ['precision', 0.42],
        ['recall', 0.42],
      ]),
    ).toEqual({ kind: 'ambiguous', label: '' })
  })

  /** 验证缺少精确率指标时返回未知结果。 */
  it('摘要里没有精确率这一项时不下任何结论', () => {
    expect(positiveClassOf(TWO, [['accuracy', 0.9]])).toEqual({
      kind: 'unknown',
      label: '',
    })
  })

  /** 验证缺少召回率指标时返回未知结果。 */
  it('只有精确率没有召回率时也不下结论', () => {
    expect(positiveClassOf(TWO, [['precision', 0.75]])).toEqual({
      kind: 'unknown',
      label: '',
    })
  })

  /** 验证类别为空时不判定为正类缺席而返回未知。 */
  it('测试集空成一个类目都没有时不说正类缺席', () => {
    expect(
      positiveClassOf(
        [],
        [
          ['precision', null],
          ['recall', null],
        ],
      ),
    ).toEqual({ kind: 'unknown', label: '' })
  })

  /** 验证非方阵混淆矩阵返回未知结果。 */
  it('矩阵读不成方阵时不下结论', () => {
    const broken = classesOf(['0', '1'], [[1, 2]])

    expect(
      positiveClassOf(broken, [
        ['precision', 1],
        ['recall', 1],
      ]),
    ).toEqual({ kind: 'unknown', label: '' })
  })

  /** 验证精确率无定义时仍可依据召回率匹配正类。 */
  it('某一类没被判到过时精确率无定义，仍能靠召回率对上', () => {
    const skewed = classesOf(
      ['0', '1'],
      [
        [4, 0],
        [6, 0],
      ],
    )

    expect(
      positiveClassOf(skewed, [
        ['precision', null],
        ['recall', 0],
      ]),
    ).toEqual({ kind: 'found', label: '1' })
  })
})
