/**
 * @fileoverview 验证内置图标标识、固定色图标列表与局部渐变前缀命名空间同 icons.svg 文件内容的一致性契约。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_FIXED_COLOR_SPRITES,
  TWIN_2D_SPRITE_GRADIENT_IDS,
  TWIN_2D_SPRITE_IDS,
} from '../src/kinds'
import { svgGradientDomId } from '../src/paintVec'

// 内置图标雪碧图 SVG 文件内容
const SPRITE_SVG = readFileSync(
  join(process.cwd(), 'packages', 'twin2d', 'src', 'render', 'icons.svg'),
  'utf8',
)

const SYMBOL_RE = /<symbol\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/symbol>/g // 匹配单个图标 symbol 元素的正则
const HEX_RE = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})(?![0-9a-zA-Z_-])/g // 匹配硬编码十六进制色值的正则
const GRADIENT_RE = /<(?:linear|radial)Gradient\b[^>]*\bid="([^"]+)"/g // 匹配文档级渐变定义的正则

/** 提取雪碧图文件中全部 symbol 标识及其硬编码色值计数。 */
function symbolsInFile(): { id: string; hexCount: number }[] {
  return [...SPRITE_SVG.matchAll(SYMBOL_RE)].map((match) => ({
    id: match[1] ?? '',
    hexCount: (match[2] ?? '').match(HEX_RE)?.length ?? 0,
  }))
}

/** 提取雪碧图文件中全部文档级渐变定义标识。 */
function gradientIdsInFile(): string[] {
  return [...SPRITE_SVG.matchAll(GRADIENT_RE)].map((match) => match[1] ?? '')
}

/** 验证 TWIN_2D_SPRITE_IDS 常量与雪碧图 symbol 定义一致且无重复。 */
describe('TWIN_2D_SPRITE_IDS ↔ icons.svg', () => {
  /** 验证常量列表与文件中的 symbol 标识双向相等。 */
  it('常量与文件里的 symbol id 双向逐项相等', () => {
    const inFile = symbolsInFile().map((symbol) => symbol.id)

    expect([...TWIN_2D_SPRITE_IDS].sort()).toEqual([...inFile].sort())
  })

  /** 验证雪碧图中的 symbol 标识不存在重复。 */
  it('文件里 symbol id 不重复——重了后一枚会悄悄盖掉前一枚', () => {
    const inFile = symbolsInFile().map((symbol) => symbol.id)

    expect(new Set(inFile).size).toBe(inFile.length)
  })
})

/** 验证 TWIN_2D_FIXED_COLOR_SPRITES 常量与雪碧图硬编码色值图标一致。 */
describe('TWIN_2D_FIXED_COLOR_SPRITES ↔ icons.svg', () => {
  /** 验证固定色名单精确等于包含硬编码色值的图标集合。 */
  it('名单逐项等于文件里「硬编码色值 > 0」的那批 symbol', () => {
    const colored = symbolsInFile()
      .filter((symbol) => symbol.hexCount > 0)
      .map((symbol) => symbol.id)

    expect([...TWIN_2D_FIXED_COLOR_SPRITES].sort()).toEqual([...colored].sort())
  })

  /** 验证固定色名单之外的图标均不包含硬编码色值。 */
  it('名单外的每一枚都一个硬编码色值都没有，才吃得住 ico.color', () => {
    const fixed = new Set<string>(TWIN_2D_FIXED_COLOR_SPRITES)
    const tintable = symbolsInFile().filter((symbol) => !fixed.has(symbol.id))

    expect(tintable.map((symbol) => [symbol.id, symbol.hexCount])).toEqual(
      tintable.map((symbol) => [symbol.id, 0]),
    )
  })
})

/** 验证局部渐变实例前缀与雪碧图文档级渐变标识命名空间隔离。 */
describe('局部渐变的实例前缀 ↔ icons.svg 的文档级渐变', () => {
  /** 验证文档级渐变标识常量与雪碧图定义一致。 */
  it('TWIN_2D_SPRITE_GRADIENT_IDS 就是文件里那批渐变 id', () => {
    expect([...TWIN_2D_SPRITE_GRADIENT_IDS].sort()).toEqual(
      gradientIdsInFile().sort(),
    )
  })

  /** 验证实例渐变标识生成方案不会与指定文档级渐变标识冲突。 */
  it.each(gradientIdsInFile())('前缀方案产不出 %s', (docId) => {
    const forged = ['', 'a', docId, `${docId}-`].flatMap((prefix) =>
      ['', docId, `${prefix}${docId}`].map((id) =>
        svgGradientDomId(prefix, id),
      ),
    )

    expect(forged.some((id) => id === docId)).toBe(false)
  })

  /** 验证文档级渐变标识均不以局部渐变前缀开头。 */
  it('文件里那批 id 一个都不以实例前缀的引子开头，所以两个命名空间不相交', () => {
    const lead = svgGradientDomId('', '').slice(0, 4)

    expect(lead).toBe('t2g-')
    expect(gradientIdsInFile().some((id) => id.startsWith(lead))).toBe(false)
  })
})
