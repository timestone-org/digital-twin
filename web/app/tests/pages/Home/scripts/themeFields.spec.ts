/**
 * @fileoverview 验证自定义主题编辑草稿与主题令牌结构之间的双向转换及品牌字段读取规则。
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_THEME_ID, getTheme } from '@dt/tokens'

import {
  MODE_OPTIONS,
  THEME_COLOR_FIELDS,
  buildTokens,
  readColors,
  readText,
  themeAccent,
} from '@/pages/Home/scripts/themeFields'

const DEFAULTS = getTheme(DEFAULT_THEME_ID).tokens // 内置默认主题令牌

/** 主题令牌读取为编辑草稿契约。 */
describe('读成编辑草稿', () => {
  /** 验证未覆盖的颜色字段回落至内置默认值。 */
  it('库里没覆盖过的项用内置默认色，不是空串', () => {
    const draft = readColors(undefined)

    expect(draft['accent.primary']).toBe(DEFAULTS.accent.primary)
    expect(Object.keys(draft)).toHaveLength(THEME_COLOR_FIELDS.length)
  })

  /** 验证已覆盖的颜色字段保留配置值。 */
  it('库里覆盖过的项按库里的值回填', () => {
    const draft = readColors({ accent: { primary: '#123456' } })

    expect(draft['accent.primary']).toBe('#123456')
    expect(draft['state.danger']).toBe(DEFAULTS.state.danger)
  })

  /** 验证结构不合法的字段回落至默认值。 */
  it('形状对不上的 blob 当成没覆盖，而不是把它当颜色用', () => {
    const draft = readColors({ accent: '不是对象' })

    expect(draft['accent.primary']).toBe(DEFAULTS.accent.primary)
  })
})

/** 编辑草稿收敛为主题令牌契约。 */
describe('收敛回落库形状', () => {
  /** 验证仅将已登记字段按分组结构输出为主题令牌。 */
  it('按组嵌套，且只写登记过的那几项', () => {
    const tokens = buildTokens(readColors({ accent: { primary: '#abcdef' } }))

    expect(tokens.accent).toEqual({
      primary: '#abcdef',
      secondary: DEFAULTS.accent.secondary,
    })
    expect(Object.keys(tokens).sort()).toEqual([
      'accent',
      'state',
      'surface',
      'text',
    ])
  })

  /** 验证草稿缺失项使用默认色补齐。 */
  it('草稿里缺的项用回落值补齐，不写 undefined 进去', () => {
    const tokens = buildTokens({})

    expect(tokens.text).toEqual({ primary: DEFAULTS.text.primary })
  })
})

/** 主题列表主色与品牌文本字段读取契约。 */
describe('列表与品牌字段的读取', () => {
  /** 验证读取主色并在缺失时回落至内置默认主色。 */
  it('色点取主色，取不到时回落内置默认', () => {
    expect(themeAccent({ accent: { primary: '#0f0f0f' } })).toBe('#0f0f0f')
    expect(themeAccent({})).toBe(DEFAULTS.accent.primary)
  })

  /** 验证非字符串类型的品牌字段按空字符串处理。 */
  it('非字符串的 blob 字段当成没写过', () => {
    expect(readText({ productName: 42 }, 'productName')).toBe('')
    expect(readText({ productName: '园区' }, 'productName')).toBe('园区')
  })

  /** 验证主题明暗模式选项完整包含深色与浅色。 */
  it('明暗两档都给得出来', () => {
    expect(MODE_OPTIONS.map((option) => option.value)).toEqual([
      'dark',
      'light',
    ])
  })
})
