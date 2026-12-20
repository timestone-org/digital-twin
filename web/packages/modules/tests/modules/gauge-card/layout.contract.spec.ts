/**
 * @fileoverview 验证仪表卡片五档几何样式均具备确定宽度且不使用宽高比约束。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { GAUGE_SHAPE_VALUES } from '../../../src/modules/gauge-card/options'

// 仪表几何样式表内容
const SHEET = readFileSync(
  join(process.cwd(), 'packages/modules/src/modules/gauge-card/_variants.scss'),
  'utf8',
)

// 各几何档位对应的图形选择器链
const CHAIN_OF: Readonly<Record<string, readonly string[]>> = {
  arc: ['.gc-shape--arc .gc-figure', '.gc-arc'],
  linear: [
    '.gc-shape--linear .gc-figure,\n.gc-shape--track .gc-figure',
    '.gc-bar',
  ],
  track: ['.gc-bar'],
  tank: ['.gc-tank'],
  thermometer: ['.gc-thermo__tube', '.gc-thermo__bulb'],
}

/**
 * 提取指定样式选择器块中的属性名列表。
 * @param selector 目标 CSS 选择器文本
 */
function declarationsOf(selector: string): string[] {
  const at = SHEET.indexOf(`\n${selector} {`)
  if (at < 0) return []
  const body = SHEET.slice(at, SHEET.indexOf('\n}', at))
  return [...body.matchAll(/^\s{2}([a-z-]+):/gm)].map(([, name]) => name ?? '')
}

/** 校验五档几何的图形宽度声明契约。 */
describe('五档几何的宽度', () => {
  /** 确认五档几何均已登记图形选择器链。 */
  it('扫描本身没有空转——五档都登记了自己的图形链', () => {
    expect(GAUGE_SHAPE_VALUES.length).toBe(5)
    expect(
      GAUGE_SHAPE_VALUES.filter((shape) => CHAIN_OF[shape] === undefined),
    ).toEqual([])
  })

  /** 确认每档图形链至少包含一处显式宽度声明。 */
  it('每一档的图形链上都至少有一处写死宽度', () => {
    const thin = GAUGE_SHAPE_VALUES.filter(
      (shape) =>
        !(CHAIN_OF[shape] ?? []).some((selector) =>
          declarationsOf(selector).includes('width'),
        ),
    )

    expect(thin).toEqual([])
  })

  /** 确认声明提取逻辑可命中存在的选择器并忽略不存在的选择器。 */
  it('扫描器真的读得出声明，不是恒空', () => {
    expect(declarationsOf('.gc-arc')).toContain('width')
    expect(declarationsOf('.gc-不存在')).toEqual([])
  })

  /** 确认几何样式表中不包含 aspect-ratio 属性声明。 */
  it('样式表里一处 aspect-ratio 都不许有', () => {
    const lines = SHEET.split('\n')
      .map((line, at) => ({ at: at + 1, line }))
      .filter(({ line }) => /^\s*aspect-ratio\s*:/.test(line))
      .map(({ at, line }) => `${String(at)}: ${line.trim()}`)

    expect(lines).toEqual([])
  })
})
