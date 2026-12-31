/** @fileoverview 颜色规格解析与缓存契约测试，覆盖 hex 解析、宿主样式 token 读取与无效值返回空。 */
import { afterEach, describe, expect, it } from 'vitest'

import {
  ACCENT_COLOR_TOKEN,
  ColorSpecCache,
  resolveColorSpec,
} from '../src/themeColor'

let hosts: HTMLElement[] = []

/**
 * 创建并挂载设置了指定样式变量的宿主元素。
 * @param token CSS 自定义属性名
 * @param value CSS 自定义属性值
 */
function hostWith(token: string, value: string): HTMLElement {
  const element = document.createElement('div')
  element.style.setProperty(token, value)
  document.body.append(element)
  hosts.push(element)
  return element
}

afterEach(() => {
  for (const host of hosts) host.remove()
  hosts = []
})

/** 验证各类颜色规格字符串的解析结果。 */
describe('颜色规格解析', () => {
  /** 验证标准六位 hex 色值解析为对应颜色。 */
  it('六位 hex 逐通道解析', () => {
    expect(resolveColorSpec('#3f8aa6', null)?.getHexString()).toBe('3f8aa6')
  })

  /** 验证三位缩写 hex 色值正确展开并解析。 */
  it('三位缩写 hex 也认', () => {
    expect(resolveColorSpec('#0f8', null)?.getHexString()).toBe('00ff88')
  })

  /** 验证色值字符串首尾空白不影响解析。 */
  it('两端空白不影响解析', () => {
    expect(resolveColorSpec('  #112233  ', null)?.getHexString()).toBe('112233')
  })

  /** 验证样式变量从宿主元素的级联样式中解析。 */
  it('token 从宿主的级联里取值', () => {
    const host = hostWith(ACCENT_COLOR_TOKEN, '#00cefc')

    expect(resolveColorSpec(ACCENT_COLOR_TOKEN, host)?.getHexString()).toBe(
      '00cefc',
    )
  })

  /** 验证样式变量为 rgb 函数格式时正常解析。 */
  it('token 的取值是 rgb() 函数式时同样认', () => {
    const host = hostWith('--probe', 'rgb(0, 128, 255)')

    expect(resolveColorSpec('--probe', host)?.getHexString()).toBe('0080ff')
  })

  /** 验证缺少宿主元素时样式变量解析返回空值。 */
  it('没有宿主时 token 取不出，返回 null', () => {
    expect(resolveColorSpec(ACCENT_COLOR_TOKEN, null)).toBeNull()
  })

  /** 验证宿主未定义指定样式变量时解析返回空值。 */
  it('宿主上没定义这个 token 时返回 null', () => {
    const host = hostWith('--probe', '#00cefc')

    expect(resolveColorSpec('--missing', host)).toBeNull()
  })

  /** 验证非法颜色取值解析返回空值。 */
  it('取值不是颜色时返回 null，不硬塞给 setStyle', () => {
    const host = hostWith('--probe', 'not-a-color')

    expect(resolveColorSpec('--probe', host)).toBeNull()
  })

  /** 验证非 hex 且非样式变量的字符串解析返回空值。 */
  it('既不是 hex 也不是 token 的字符串返回 null', () => {
    expect(resolveColorSpec('red', null)).toBeNull()
    expect(resolveColorSpec('', null)).toBeNull()
  })
})

/** 验证颜色规格缓存的复用、负缓存与清空刷新行为。 */
describe('颜色规格的记忆表', () => {
  /** 验证同一颜色规格多次读取返回缓存实例。 */
  it('同一个规格只解析一次', () => {
    const host = hostWith('--probe', '#00cefc')
    const cache = new ColorSpecCache(host)

    const first = cache.get('--probe')

    expect(cache.get('--probe')).toBe(first)
  })

  /** 验证无法解析的颜色规格同样被缓存为空值。 */
  it('解析不出来的规格也记住，不每帧重试一遍', () => {
    const cache = new ColorSpecCache(null)

    expect(cache.get('--missing')).toBeNull()
    expect(cache.get('--missing')).toBeNull()
  })

  /** 验证空字符串规格直接返回空值且不写入缓存。 */
  it('空串一律 null，不进表', () => {
    expect(new ColorSpecCache(null).get('')).toBeNull()
  })

  /** 验证清空缓存后重新解析宿主最新样式变量。 */
  it('清空之后重新解析，换肤能跟上', () => {
    const host = hostWith('--probe', '#00cefc')
    const cache = new ColorSpecCache(host)
    const before = cache.get('--probe')

    host.style.setProperty('--probe', '#ff0000')
    cache.clear()

    expect(cache.get('--probe')).not.toBe(before)
    expect(cache.get('--probe')?.getHexString()).toBe('ff0000')
  })
})
