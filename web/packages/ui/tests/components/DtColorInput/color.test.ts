/** @fileoverview 颜色规范化、CSS 转换、语义描述与 hex 解析工具的契约测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  describeColorSpec,
  expandHex,
  resolveColorToHex,
  rgbToHex,
  toCssColor,
} from '../../../src/components/DtColorInput/color'

/**
 * 创建并挂载写入指定 CSS 变量的临时宿主节点。
 * @param vars 要写入宿主样式的 CSS 变量映射
 */
function hostWith(vars: Record<string, string>): HTMLElement {
  const host = document.createElement('div')
  for (const [name, value] of Object.entries(vars)) {
    host.style.setProperty(name, value)
  }
  document.body.appendChild(host)
  return host
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证 expandHex 对合法与非法十六进制色值的处理。 */
describe('expandHex', () => {
  /** 验证简写、大小写及带空白的合法 hex 规范化为小写六位格式。 */
  it.each([
    ['#abc', '#aabbcc'],
    ['#ABC', '#aabbcc'],
    ['#00cefc', '#00cefc'],
    ['#00CEFC', '#00cefc'],
    ['  #fff  ', '#ffffff'],
  ])('把 %j 规范成 %j', (raw, expected) => {
    expect(expandHex(raw)).toBe(expected)
  })

  /** 验证非法 hex 字符串返回 null。 */
  it.each(['', 'abc', '#ab', '#abcd', '#abcde', '#gggggg', 'rgb(1,2,3)'])(
    '%j 不是 hex',
    (raw) => {
      expect(expandHex(raw)).toBeNull()
    },
  )
})

/** 验证 rgbToHex 对 rgb、rgba 与 color(srgb) 语法的转换规则。 */
describe('rgbToHex', () => {
  /** 验证逗号分隔的 rgb() 可解析为 hex。 */
  it('逗号分隔的 rgb() 解析得出', () => {
    expect(rgbToHex('rgb(0, 206, 252)')).toBe('#00cefc')
  })

  /** 验证空格分隔的现代 rgb() 语法可解析为 hex。 */
  it('⚠ 空格分隔的现代写法也要认：getComputedStyle 两种都会给', () => {
    expect(rgbToHex('rgb(0 206 252)')).toBe('#00cefc')
  })

  /** 验证 rgba() 忽略透明度通道并转换 RGB 部分。 */
  it('rgba() 的透明度丢弃，取色器无从表达它', () => {
    expect(rgbToHex('rgba(255, 0, 0, 0.5)')).toBe('#ff0000')
  })

  /** 验证小于 16 的通道值补齐两位十六进制字符。 */
  it('单通道值补足两位', () => {
    expect(rgbToHex('rgb(1, 2, 3)')).toBe('#010203')
  })

  /** 验证小数通道值四舍五入后转换。 */
  it('小数通道四舍五入', () => {
    expect(rgbToHex('rgb(0.6, 1.4, 2.5)')).toBe('#010103')
  })

  /** 验证超出 0–255 范围的通道值被裁剪至有效区间。 */
  it('越界通道夹回 0–255', () => {
    expect(rgbToHex('rgb(-20, 300, 128)')).toBe('#00ff80')
  })

  /** 验证非法 rgb 字符串返回 null。 */
  it.each(['', '#00cefc', 'rgb(1,2)', 'rgb(., ., .)', 'color(srgb . 0 0)'])(
    '%j 解析不出 rgb',
    (raw) => {
      expect(rgbToHex(raw)).toBeNull()
    },
  )

  /** 验证 color(srgb) 语法可转换为对应的 hex 色值。 */
  it('兼容浏览器为 color-mix 返回的 color(srgb 0..1) 语法', () => {
    expect(rgbToHex('color(srgb 0 0.5 1 / 0.08)')).toBe('#0080ff')
    expect(rgbToHex('color(srgb 1 0 0)')).toBe('#ff0000')
  })
})

/** 验证 describeColorSpec 对 CSS 变量与混合色表达式的语义翻译。 */
describe('describeColorSpec', () => {
  /** 验证 var() 与 color-mix() 表达式生成对应语义标签。 */
  it('把 var() 与 color-mix() 表达式翻译成语义标签', () => {
    expect(describeColorSpec('var(--accent-primary)')).toBe('主题强调色')
    expect(describeColorSpec('var(--border-subtle)')).toBe('弱边框色')
    expect(describeColorSpec('var(--custom-brand)')).toBe('变量 custom-brand')
    expect(
      describeColorSpec(
        'color-mix(in srgb, var(--accent-primary) 8%, transparent)',
      ),
    ).toBe('主题强调色 · 8%')
    expect(
      describeColorSpec('color-mix(in srgb, var(--custom-x) 20%, white)'),
    ).toBe('变量 custom-x · 20%')
    expect(
      describeColorSpec('color-mix(in srgb, var(--accent-primary), white)'),
    ).toBe('主题强调色')
    expect(describeColorSpec('color-mix(in srgb, #fff 50%, #000)')).toBe(
      '主题混合色',
    )
  })

  /** 验证普通色值、裸变量名与空串返回 null。 */
  it('普通色值、裸 token 与空串返回 null，继续展示原文输入框', () => {
    expect(describeColorSpec('')).toBeNull()
    expect(describeColorSpec('#00cefc')).toBeNull()
    expect(describeColorSpec('--accent-primary')).toBeNull()
    expect(describeColorSpec('rgb(1, 2, 3)')).toBeNull()
  })
})

/** 验证 toCssColor 对裸变量名、常规色值与空值的转换。 */
describe('toCssColor', () => {
  /** 验证裸 CSS 变量名补全为 var() 调用。 */
  it('裸 token 补成 var()', () => {
    expect(toCssColor('--accent-primary')).toBe('var(--accent-primary)')
  })

  /** 验证合法 CSS 色值原样返回。 */
  it.each(['var(--accent-primary)', '#00cefc', 'red'])(
    '%j 原样交给浏览器',
    (raw) => {
      expect(toCssColor(raw)).toBe(raw)
    },
  )

  /** 验证空值回退为 transparent。 */
  it.each([undefined, null, '', '   '])('%j 渲染成透明', (raw) => {
    expect(toCssColor(raw)).toBe('transparent')
  })
})

/** 验证 resolveColorToHex 对字面色值、变量链路与异常情况的解析。 */
describe('resolveColorToHex', () => {
  /** 验证十六进制色值直接规范化返回。 */
  it('hex 直接过', () => {
    expect(resolveColorToHex('#abc', null)).toBe('#aabbcc')
  })

  /** 验证 rgb() 色值直接转换返回。 */
  it('rgb() 直接过', () => {
    expect(resolveColorToHex('rgb(0,206,252)', null)).toBe('#00cefc')
  })

  /** 验证空白字符串返回 null。 */
  it('空串解析不出', () => {
    expect(resolveColorToHex('  ', null)).toBeNull()
  })

  /** 验证缺少宿主节点时变量无法解析并返回 null。 */
  it('没有宿主时 token 解析不出，不猜一个色', () => {
    expect(resolveColorToHex('--accent-primary', null)).toBeNull()
  })

  /** 验证裸变量名从宿主计算样式中读取色值。 */
  it('裸 token 从宿主的级联里取值', () => {
    const host = hostWith({ '--brand': '#00cefc' })
    expect(resolveColorToHex('--brand', host)).toBe('#00cefc')
  })

  /** 验证 var() 表达式与裸变量名解析结果一致。 */
  it('var() 写法与裸 token 等价', () => {
    const host = hostWith({ '--brand': '#00cefc' })
    expect(resolveColorToHex('var(--brand)', host)).toBe('#00cefc')
  })

  /** 验证链式引用的 CSS 变量按顺序解析至最终色值。 */
  it('token 指向另一个 token 时逐跳解析', () => {
    const host = hostWith({ '--brand': 'var(--seed)', '--seed': '#abc' })
    expect(resolveColorToHex('--brand', host)).toBe('#aabbcc')
  })

  /** 验证未定义变量返回 null。 */
  it('未定义的 token 解析不出', () => {
    expect(resolveColorToHex('--nope', hostWith({}))).toBeNull()
  })

  /** 验证循环引用的变量受跳数上限保护并返回 null。 */
  it('⚠ token 原样自引用时有跳数上限，不会把调用方挂死', () => {
    const declaration = window.getComputedStyle(document.createElement('div'))
    vi.spyOn(declaration, 'getPropertyValue').mockReturnValue('var(--loop)')
    vi.spyOn(window, 'getComputedStyle').mockReturnValue(declaration)
    expect(
      resolveColorToHex('--loop', document.createElement('div')),
    ).toBeNull()
  })

  /** 验证解析命名颜色后不会在宿主中遗留临时探针节点。 */
  it('颜色名交给探针去算，算不出也不把探针留在 DOM 里', () => {
    const host = hostWith({})
    const before = host.childNodes.length
    resolveColorToHex('rebeccapurple', host)
    expect(host.childNodes.length).toBe(before)
  })
})
