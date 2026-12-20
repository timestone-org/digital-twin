/**
 * @fileoverview 验证卡片部件占位档解析与扁平部件列表成行分组规则。
 */
import { describe, expect, it } from 'vitest'

import { readPlace, toCardLines } from '../../src/cardParts/lines'
import type { CardPartPlace } from '../../src/cardParts/define'

/**
 * 将占位档序列转换为仅保留占位名称的行结构。
 * @param places 扁平占位档序列
 */
function lines(places: readonly CardPartPlace[]) {
  return toCardLines(places, (one) => one).map((line) => ({
    block: line.block?.part ?? null,
    left: line.left.map((one) => one.part),
    right: line.right.map((one) => one.part),
  }))
}

/** 占位档解析规则。 */
describe('占位档', () => {
  /** 验证三种合法占位档均可原样识别。 */
  it('三档各自认得出来', () => {
    expect(readPlace('block')).toBe('block')
    expect(readPlace('left')).toBe('left')
    expect(readPlace('right')).toBe('right')
  })

  /** 验证缺失或未知占位档统一回落为整行。 */
  it('没配过、或认不出的一律当整行，不丢件', () => {
    expect(readPlace(undefined)).toBe('block')
    expect(readPlace('middle')).toBe('block')
  })
})

/** 扁平部件列表按占位档分组为行的规则。 */
describe('成行', () => {
  /** 验证空输入返回空行列表。 */
  it('一件都没有时没有行', () => {
    expect(lines([])).toEqual([])
  })

  /** 验证连续整行部件各自独占一行。 */
  it('整行档各占一行', () => {
    expect(lines(['block', 'block'])).toEqual([
      { block: 'block', left: [], right: [] },
      { block: 'block', left: [], right: [] },
    ])
  })

  /** 验证相邻左右部件合并为同一行。 */
  it('左右配对成一行', () => {
    expect(lines(['left', 'right'])).toEqual([
      { block: null, left: ['left'], right: ['right'] },
    ])
  })

  /** 验证同一侧簇支持放置多个部件。 */
  it('同一簇能摆多件，一行三件也摆得下', () => {
    expect(lines(['left', 'left', 'right'])).toEqual([
      { block: null, left: ['left', 'left'], right: ['right'] },
    ])
  })

  /** 验证仅含右件时仍保留空左簇并归入右簇。 */
  it('只有右件时左簇是空的，它仍靠右', () => {
    expect(lines(['right'])).toEqual([
      { block: null, left: [], right: ['right'] },
    ])
  })

  /** 验证右件之后再次出现左件时另起新行。 */
  it('右件之后再来左件，起新的一行', () => {
    expect(lines(['left', 'right', 'left', 'right'])).toEqual([
      { block: null, left: ['left'], right: ['right'] },
      { block: null, left: ['left'], right: ['right'] },
    ])
  })

  /** 验证整行部件将前后两组左右配对分隔为不同行。 */
  it('整行档把前后两组配对切开', () => {
    expect(lines(['left', 'right', 'block', 'left', 'right'])).toEqual([
      { block: null, left: ['left'], right: ['right'] },
      { block: 'block', left: [], right: [] },
      { block: null, left: ['left'], right: ['right'] },
    ])
  })

  /** 验证成行结果保留各部件在原始列表中的索引。 */
  it('原表下标带得回去——右栏选中靠它对回原件', () => {
    const out = toCardLines(['block', 'left', 'right'] as const, (one) => one)

    expect(out[0]?.block?.index).toBe(0)
    expect(out[1]?.left[0]?.index).toBe(1)
    expect(out[1]?.right[0]?.index).toBe(2)
  })
})
