/** @fileoverview 验证背景图片来源判别、横幅贴底铺法与铺满背景铺法的格式化契约。 */
import { describe, expect, it } from 'vitest'

import {
  bannerBackground,
  coverBackground,
  imageSourceKind,
} from '../../src/shared/background'

/** 验证背景图片来源类型判别规则。 */
describe('来源判别', () => {
  /** 验证空字符串与纯空白识别为空值。 */
  it('空与纯空白都是没填', () => {
    expect(imageSourceKind('')).toBe('empty')
    expect(imageSourceKind('   ')).toBe('empty')
  })

  /** 验证 url、渐变与 var 开头的字符串识别为 CSS 值。 */
  it('url / 渐变 / var 开头的按 CSS 值处理', () => {
    expect(imageSourceKind('url(/a.png)')).toBe('css')
    expect(imageSourceKind('linear-gradient(90deg, red, blue)')).toBe('css')
    expect(imageSourceKind('var(--fx-decor-topbg) center bottom')).toBe('css')
  })

  /** 验证其余非空字符串识别为图片地址。 */
  it('其余当作可直接取回的地址', () => {
    expect(imageSourceKind('/assets/a.png')).toBe('url')
    expect(imageSourceKind('https://x/a.png')).toBe('url')
  })
})

/** 验证整宽贴底的横幅背景格式化规则。 */
describe('整宽贴底的横幅铺法', () => {
  /** 验证空输入返回空字符串。 */
  it('没填就给空串，调用方据此不渲染这一层', () => {
    expect(bannerBackground('  ')).toBe('')
  })

  /** 验证 CSS 简写值原样透传。 */
  it('CSS 简写原样透传，不再包一层', () => {
    const value = 'var(--fx-decor-topbg) center bottom / 100% 100% no-repeat'

    expect(bannerBackground(value)).toBe(value)
  })

  /** 验证图片地址包装为整宽贴底的背景声明。 */
  it('地址包成整宽贴底', () => {
    expect(bannerBackground('/a.png')).toBe(
      'url("/a.png") center bottom / 100% 100% no-repeat',
    )
  })

  /** 验证移除地址中的引号、反斜杠与换行字符。 */
  it('地址里的引号 / 反斜杠 / 换行一律剔掉，免得截断声明', () => {
    expect(bannerBackground('a".png')).toContain('url("a.png")')
    expect(bannerBackground('a\n.png')).toContain('url("a.png")')
    expect(bannerBackground('a\\.png')).toContain('url("a.png")')
  })
})

/** 验证铺满容器的背景字段格式化规则。 */
describe('盖满整块的铺法', () => {
  /** 验证空输入返回全空背景属性对象。 */
  it('没填时 image 是空串，调用方据此不渲染这一层', () => {
    expect(coverBackground('  ')).toEqual({
      image: '',
      size: '',
      position: '',
      repeat: '',
    })
  })

  /** 验证 CSS 值原样透传且保留默认平铺行为。 */
  it('CSS 值原样透传，且不替它钉铺法', () => {
    const value = 'repeating-linear-gradient(45deg, #111 0 4px, #222 4px 8px)'

    expect(coverBackground(value)).toEqual({
      image: value,
      size: '',
      position: '',
      repeat: '',
    })
  })

  /** 验证图片地址包装为居中等比覆盖且不平铺的背景属性。 */
  it('地址包成 url() 并按 cover 居中不平铺', () => {
    expect(coverBackground('/a.png')).toEqual({
      image: 'url("/a.png")',
      size: 'cover',
      position: 'center',
      repeat: 'no-repeat',
    })
  })

  /** 验证铺满背景同样剔除地址中的引号、反斜杠与换行字符。 */
  it('地址里的引号 / 反斜杠 / 换行一律剔掉，免得截断声明', () => {
    expect(coverBackground('a".png').image).toBe('url("a.png")')
    expect(coverBackground('a\n.png').image).toBe('url("a.png")')
    expect(coverBackground('a\\.png').image).toBe('url("a.png")')
  })
})
