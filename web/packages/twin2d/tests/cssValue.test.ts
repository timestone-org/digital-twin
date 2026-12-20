/**
 * @fileoverview 测试 CSS 值安全校验、清洗、变量兜底链与强调色解析逻辑。
 */
import { describe, expect, it } from 'vitest'

import {
  CSS_VALUE_MAX_LEN,
  cssVarChain,
  isSafeCssValue,
  resolveAccent,
  sanitizeCssValue,
} from '../src/cssValue'

const MAX_LEN = 200 // CSS 值最大允许长度

/** 验证 CSS 值最大长度常量。 */
describe('CSS_VALUE_MAX_LEN', () => {
  /** 验证长度上限常量值为 200。 */
  it('长度上限就是 200，改它等于改判据', () => {
    expect(CSS_VALUE_MAX_LEN).toBe(MAX_LEN)
  })
})

/** 验证 isSafeCssValue 拒绝各类不安全 CSS 值。 */
describe('isSafeCssValue 拒的那些', () => {
  /** 验证拒绝标准 url() 表达式。 */
  it('原样的 url( 被拒——它能把请求打到外部', () => {
    expect(isSafeCssValue('url(https://evil.example/x.png)')).toBe(false)
  })

  /** 验证拒绝大写及带空白的 URL 函数写法。 */
  it('大写与括号前的空白挡不住判据', () => {
    expect(isSafeCssValue('URL (#x)')).toBe(false)
  })

  /** 验证拒绝字母间插入空白的 url 变体。 */
  it('字母之间塞空白也当 url 拦下', () => {
    expect(isSafeCssValue('u r l ( #x )')).toBe(false)
  })

  /** 验证拒绝字母间插入控制字符的 url 变体。 */
  it('字母之间塞控制字符同样被拒', () => {
    expect(isSafeCssValue('u\rl(#x)')).toBe(false)
  })

  /** 验证拒绝 @import 规则。 */
  it('@import 被拒', () => {
    expect(isSafeCssValue('@import "evil.css"')).toBe(false)
  })

  /** 验证拒绝含空白或大写变体的 @import 规则。 */
  it('@ 与 import 之间的空白同样挡不住', () => {
    expect(isSafeCssValue('@ IMPORT "evil.css"')).toBe(false)
  })

  /** 验证拒绝包含反斜杠转义的值。 */
  it('反斜杠被拒——转义能把判据绕过去', () => {
    expect(isSafeCssValue('u\\rl(#x)')).toBe(false)
  })

  /** 验证拒绝控制字符边界值。 */
  it('控制字符区的首尾两端都被拒', () => {
    expect(isSafeCssValue('red\u0000')).toBe(false)
    expect(isSafeCssValue('red\u001f')).toBe(false)
  })

  /** 验证拒绝 DEL 控制字符。 */
  it('DEL 也算控制字符', () => {
    expect(isSafeCssValue('red\u007f')).toBe(false)
  })

  /** 验证拒绝超过长度上限的值。 */
  it('超过 200 字符被拒', () => {
    expect(isSafeCssValue('a'.repeat(MAX_LEN + 1))).toBe(false)
  })
})

/** 验证 isSafeCssValue 放行合法 CSS 值。 */
describe('isSafeCssValue 放的那些', () => {
  /** 验证恰好达到长度上限的值被放行。 */
  it('恰好 200 字符放行——上限是闭区间', () => {
    expect(isSafeCssValue('a'.repeat(MAX_LEN))).toBe(true)
  })

  /** 验证放行 var() 变量引用。 */
  it('var() 放行', () => {
    expect(isSafeCssValue('var(--accent-primary)')).toBe(true)
  })

  /** 验证放行 color-mix() 表达式。 */
  it('color-mix() 放行', () => {
    expect(
      isSafeCssValue('color-mix(in srgb, var(--t2-accent) 40%, transparent)'),
    ).toBe(true)
  })

  /** 验证放行 calc() 表达式。 */
  it('calc() 放行', () => {
    expect(isSafeCssValue('calc(100% - 12px)')).toBe(true)
  })

  /** 验证放行常规颜色值与渐变表达式。 */
  it('普通颜色与多层渐变放行', () => {
    expect(isSafeCssValue('#62ff8a')).toBe(true)
    expect(isSafeCssValue('linear-gradient(150deg, #101820, #1b2a33)')).toBe(
      true,
    )
  })

  /** 验证空字符串被判为安全。 */
  it('空串本身不是不安全的——空不空由 sanitizeCssValue 判', () => {
    expect(isSafeCssValue('')).toBe(true)
  })
})

/** 验证 sanitizeCssValue 的清洗与回退行为。 */
describe('sanitizeCssValue', () => {
  /** 验证合法值去除首尾空白后返回。 */
  it('合法值 trim 后原样返回', () => {
    expect(sanitizeCssValue('  #62ff8a  ', 'red')).toBe('#62ff8a')
  })

  /** 验证非字符串输入回退为默认值。 */
  it('非字符串回落缺省', () => {
    expect(sanitizeCssValue(42, 'red')).toBe('red')
    expect(sanitizeCssValue(null, 'red')).toBe('red')
  })

  /** 验证空字符串与纯空白回退为默认值。 */
  it('空串与纯空白回落缺省', () => {
    expect(sanitizeCssValue('', 'red')).toBe('red')
    expect(sanitizeCssValue('   ', 'red')).toBe('red')
  })

  /** 验证不安全值回退为默认值。 */
  it('被判据拒掉的值回落缺省，而不是原样注入', () => {
    expect(sanitizeCssValue('url(https://evil.example/x.png)', 'red')).toBe(
      'red',
    )
  })
})

/** 验证 cssVarChain 对变量与字面值的兜底链拼接。 */
describe('cssVarChain', () => {
  /** 验证多段变量名拼接为嵌套 var 表达式。 */
  it('三段拼成嵌套的 var 兜底链', () => {
    expect(cssVarChain('--a', '--b', '--c')).toBe(
      'var(--a, var(--b, var(--c)))',
    )
  })

  /** 验证单段变量名被包裹为 var() 调用。 */
  it('单段也带上 var() 包裹', () => {
    expect(cssVarChain('--a')).toBe('var(--a)')
  })

  /** 验证空参数列表返回空字符串。 */
  it('一段都没有时是空串', () => {
    expect(cssVarChain()).toBe('')
  })

  /** 验证跳过空段和纯空白段。 */
  it('空段与纯空白段直接跳过，不会拼出空的兜底位', () => {
    expect(cssVarChain('--a', '', '   ', '--c')).toBe('var(--a, var(--c))')
  })

  /** 验证单参 var() 引用可继续追加兜底项。 */
  it('已经是单参 var() 引用的段会被补上兜底', () => {
    expect(cssVarChain('var(--a)', 'var(--accent-primary)')).toBe(
      'var(--a, var(--accent-primary))',
    )
  })

  /** 验证自带兜底参数的 var() 终止后续链。 */
  it('自带兜底的 var() 视为字面值终点——它不会解析失败', () => {
    expect(cssVarChain('var(--a, red)', '--c')).toBe('var(--a, red)')
  })

  /** 验证字面值段终止后续兜底链。 */
  it('字面值段终止其后的尾链，但上层仍然嵌在它前面', () => {
    expect(cssVarChain('--a', '#62ff8a', '--c')).toBe('var(--a, #62ff8a)')
  })
})

/** 验证 resolveAccent 的三级强调色兜底链生成。 */
describe('resolveAccent 三级兜底链', () => {
  /** 验证节点、样式与全局语义变量的完整顺序。 */
  it('节点 accent 在最前，样式 accent 在中间，语义 token 收底', () => {
    expect(resolveAccent('--t2-node', '--t2-style')).toBe(
      'var(--t2-node, var(--t2-style, var(--accent-primary)))',
    )
  })

  /** 验证缺失节点强调色时由样式与全局语义变量组成链。 */
  it('节点没配时链只剩样式与 token 两级', () => {
    expect(resolveAccent('', 'var(--t2-style)')).toBe(
      'var(--t2-style, var(--accent-primary))',
    )
  })

  /** 验证两级均缺失时直接返回全局语义变量。 */
  it('两级都没配时是纯 token', () => {
    expect(resolveAccent('', '')).toBe('var(--accent-primary)')
  })

  /** 验证非法节点强调色被跳过并回退至下一级。 */
  it('被消毒拒掉的 accent 不进链，由下一级顶上', () => {
    expect(resolveAccent('url(https://evil.example/x.png)', '--t2-style')).toBe(
      'var(--t2-style, var(--accent-primary))',
    )
  })

  /** 验证变量引用路径始终以 --accent-primary 收底。 */
  it('凡是 var 引用打头的，产出的串始终含 --accent-primary 收底', () => {
    const heads = ['', '--t2-node', 'var(--t2-node)', 'url(x)', '@import x']
    for (const head of heads) {
      expect(resolveAccent(head, 'var(--t2-style)')).toContain(
        '--accent-primary',
      )
      expect(resolveAccent(head, '')).toContain('--accent-primary')
    }
  })

  /** 验证字面色值直接返回而不继续拼接变量链。 */
  it('字面色打头时链在它那里结束——塞进 var() 头位会让整条声明非法', () => {
    expect(resolveAccent('#62ff8a', 'var(--t2-style)')).toBe('#62ff8a')
  })

  /** 验证输出字符串原样保留变量名。 */
  it('拼的是字符串，不读 token 取值——产出里原样留着变量名', () => {
    expect(resolveAccent('--t2-node', '')).toBe(
      'var(--t2-node, var(--accent-primary))',
    )
  })
})
