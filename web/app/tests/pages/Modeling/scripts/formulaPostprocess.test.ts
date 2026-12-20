/** @fileoverview 验证预测后处理算子的公式代入与缺参提示。 */
import { describe, expect, it } from 'vitest'

import type { FormulaNode } from '@/pages/Modeling/Canvas/scripts/formula'
import { formulasOf } from '@/pages/Modeling/Canvas/scripts/formulaCatalog'

/**
 * 拼接公式节点中的文本片段。
 * @param nodes 公式节点列表
 */
function textOf(nodes: readonly FormulaNode[] | null): string {
  return (nodes ?? [])
    .flatMap((item) => (item.node === 'run' ? item.terms : []))
    .map((term) => term.text)
    .join('')
}

/**
 * 获取指定算子在给定配置下的代入公式文本。
 * @param code 算子编码
 * @param config 算子配置
 */
function filled(code: string, config: Record<string, unknown>): string {
  const [spec] = formulasOf(code, { blocks: [], ports: [], config })
  return textOf(spec?.filled ?? null)
}

/** 验证后处理算子的公式展示行为。 */
describe('后处理公式', () => {
  /** 验证限幅仅配置一端时提示另一端无限制。 */
  it('限幅只设一端时说明另一端不设', () => {
    const text = filled('clamp_prediction', { lower: 0, upper: null })

    expect(text).toContain('0')
    expect(text).toContain('不设上限')
  })

  /** 验证条件替换公式代入比较符与阈值参数。 */
  it('条件替换代入比较符与两个数', () => {
    expect(
      filled('replace_prediction', { op: 'lte', threshold: 5, value: 1 }),
    ).toBe('当ŷ≤5时取1')
  })

  /** 验证取整公式代入小数位数与取整方式。 */
  it('取整代入位数与方式', () => {
    expect(filled('round_prediction', { decimals: 2, mode: 'ceil' })).toBe(
      '保留2位小数，向上取整',
    )
  })

  /** 验证后处理算子缺参时不生成代入结果并提供提示。 */
  it.each(['clamp_prediction', 'replace_prediction', 'round_prediction'])(
    '%s 缺参数时说清代不进',
    (code) => {
      const [spec] = formulasOf(code, { blocks: [], ports: [], config: {} })

      expect(spec?.filled).toBeNull()
      expect(spec?.fallback).not.toBeNull()
    },
  )
})
