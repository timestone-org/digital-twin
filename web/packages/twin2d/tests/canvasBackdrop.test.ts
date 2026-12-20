/**
 * @fileoverview 测试画布底图与背景图案 CSS 声明的求值及安全过滤规则。
 */
import { describe, expect, it } from 'vitest'

import { canvasBackdropStyles } from '../src/canvasBackdrop'
import { normalizeCanvas } from '../src/normalize'
import type { Twin2dCanvas } from '../src/types'

/** 素材引用到地址的解析函数类型。 */
type Resolve = (assetRef: string) => string

/** 始终返回空字符串的素材解析桩函数。 */
const NO_ASSETS: Resolve = () => ''

/**
 * 将素材引用映射为测试部署前缀地址。
 * @param ref 素材引用标识
 */
const OSS: Resolve = (ref) => `/oss/${ref}`

/**
 * 构造用于背景测试的归一化画布配置。
 * @param patch 画布覆盖字段
 */
function canvasOf(patch: Record<string, unknown>): Twin2dCanvas {
  return normalizeCanvas({ width: 400, height: 200, ...patch })
}

/**
 * 获取画布底图层的 CSS 变量值。
 * @param patch 画布覆盖字段
 * @param resolve 素材解析函数
 */
function backgroundOf(
  patch: Record<string, unknown>,
  resolve: Resolve = NO_ASSETS,
): string {
  return (
    canvasBackdropStyles(canvasOf(patch), resolve).background['--t2-bg'] ?? ''
  )
}

/**
 * 获取画布图案层的 CSS 变量值。
 * @param patch 画布覆盖字段
 */
function patternOf(patch: Record<string, unknown>): string {
  return (
    canvasBackdropStyles(canvasOf(patch), NO_ASSETS).pattern['--t2-pattern'] ??
    ''
  )
}

/** 验证画布底图层的样式生成与安全过滤。 */
describe('底图', () => {
  /** 验证空底图配置不输出任何样式声明。 */
  it('留空时一条声明都不产', () => {
    expect(canvasBackdropStyles(canvasOf({}), NO_ASSETS).background).toEqual({})
  })

  /** 验证素材引用经解析后生成带铺法的 url 声明。 */
  it('素材引用经解析槽落进 url() 并带上铺法', () => {
    const value = backgroundOf(
      { background: 'asset:7f3a', backgroundFit: 'contain' },
      OSS,
    )

    expect(value).toBe(
      'url("/oss/asset:7f3a") center center / contain no-repeat',
    )
  })

  /** 验证四种底图铺法各自生成对应的样式值。 */
  it('四档铺法各出各的', () => {
    const fits = ['cover', 'contain', 'stretch', 'tile']

    const values = fits.map((backgroundFit) =>
      backgroundOf({ background: '/pic.png', backgroundFit }),
    )

    expect(values).toEqual([
      'url("/pic.png") center center / cover no-repeat',
      'url("/pic.png") center center / contain no-repeat',
      'url("/pic.png") center center / 100% 100% no-repeat',
      'url("/pic.png") left top / auto repeat',
    ])
  })

  /** 验证 http 与 data 地址按图片底图处理。 */
  it('http 与 data 两种地址一样当图片用', () => {
    expect(backgroundOf({ background: 'https://cdn.example/a.png' })).toContain(
      'url("https://cdn.example/a.png")',
    )
    expect(backgroundOf({ background: 'data:image/png;base64,AA' })).toContain(
      'url("data:image/png;base64,AA")',
    )
  })

  /** 验证无法解析的素材引用不生成底图声明。 */
  it('解析不出的素材引用一层都不画', () => {
    expect(backgroundOf({ background: 'asset:7f3a' })).toBe('')
  })

  /** 验证合法的 CSS background 简写值原样输出。 */
  it('CSS background 简写原样用', () => {
    const value = backgroundOf({
      background: 'linear-gradient(180deg, #04121f, #071a2c)',
    })

    expect(value).toBe('linear-gradient(180deg, #04121f, #071a2c)')
  })

  /** 验证包含危险 url 或特殊字符的地址被过滤。 */
  it('自己写的 url() 与带引号的地址都被挡掉', () => {
    expect(
      backgroundOf({ background: 'url(https://evil.example/x.png)' }),
    ).toBe('')
    expect(backgroundOf({ background: '/a b.png' })).toBe('')
    expect(backgroundOf({ background: 'asset:x' }, () => '/oss/a").png')).toBe(
      '',
    )
  })
})

/** 验证画布图案层的样式生成规则。 */
describe('图案底', () => {
  /** 验证 none 图案不输出样式声明。 */
  it('none 一档一条声明都不产', () => {
    expect(canvasBackdropStyles(canvasOf({}), NO_ASSETS).pattern).toEqual({})
  })

  /** 验证斜织图案生成对称双层斜线渐变。 */
  it('斜织是两层角度对称的等距斜线', () => {
    const value = patternOf({
      pattern: 'weave',
      patternGap: 26,
      patternWidth: 1,
      patternColor: 'var(--border-default)',
    })

    expect(value).toBe(
      'repeating-linear-gradient(45deg, transparent 0 26px, var(--border-default) 26px 27px), ' +
        'repeating-linear-gradient(-45deg, transparent 0 26px, var(--border-default) 26px 27px)',
    )
  })

  /** 验证平行线图案仅生成单层渐变。 */
  it('平行线只出一层', () => {
    const value = patternOf({ pattern: 'lines', patternGap: 20 })

    expect(value).toContain('repeating-linear-gradient(0deg')
    expect(value).not.toContain('-45deg')
  })

  /** 验证点阵图案输出径向渐变与网格尺寸。 */
  it('点阵靠 background-size 按格铺', () => {
    const style = canvasBackdropStyles(
      canvasOf({ pattern: 'dots', patternGap: 18, patternWidth: 2 }),
      NO_ASSETS,
    ).pattern

    expect(style['--t2-pattern']).toContain('radial-gradient(circle at 50% 50%')
    expect(style['background-size']).toBe('18px 18px')
  })

  /** 验证未指定图案色时使用默认兜底色表达式。 */
  it('没给图案色时用兜底表达式', () => {
    expect(patternOf({ pattern: 'lines' })).toContain(
      'color-mix(in srgb, var(--accent-primary) 5%, transparent)',
    )
  })

  /** 验证非法图案色值回退至默认兜底色表达式。 */
  it('图案色带括号时按脏值落回兜底', () => {
    expect(patternOf({ pattern: 'lines', patternColor: 'url(x)' })).toContain(
      'var(--accent-primary)',
    )
  })
})
