/**
 * @fileoverview 验证主题引擎的默认深色回落、附加变量幂等、伴生变量同步、局部隔离与注册表契约。
 */
import { afterEach, describe, expect, it } from 'vitest'

import {
  applyTheme,
  applyScopedTheme,
  DEFAULT_THEME_ID,
  getTheme,
  hexToRgbTriplet,
  listThemes,
  TOKEN_CSS_VAR,
} from '../src/themeEngine'

const THEME_VARS = Object.values(TOKEN_CSS_VAR) // 全部核心主题 CSS 变量名列表。
const EXTRA_VARS = ['--neutral-fg-rgb', '--card-corner-display'] // 主题附加变量键列表。

/** 验证局部主题应用与祖先级联隔离行为。 */
describe('局部主题的级联隔离', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('style')
    document.body.replaceChildren()
  })

  /** 验证全局浅色下应用局部深色会完整写入核心变量、伴生变量与配色方案。 */
  it('全局浅色下独立深色写全底色、文字、伴生变量与原生配色', () => {
    applyTheme(document.documentElement, 'light')
    const rootStyle = document.documentElement.style.cssText
    const el = host()
    document.body.append(el)

    applyScopedTheme(el, 'dark-tech')

    expect(el.style.getPropertyValue('--surface-base')).toBe('#010d1e')
    expect(el.style.getPropertyValue('--text-primary')).toBe('#ffffff')
    expect(el.style.getPropertyValue('--accent-primary-rgb')).toBe(
      '0, 206, 252',
    )
    expect(el.style.getPropertyValue('--state-info-rgb')).toBe('0, 206, 252')
    expect(el.style.getPropertyValue('--neutral-fg-rgb')).toBe('255, 255, 255')
    expect(el.style.getPropertyValue('--card-corner-display')).toBe('block')
    expect(el.style.colorScheme).toBe('dark')
    expect(document.documentElement.style.cssText).toBe(rootStyle)
  })

  /** 验证局部主题会重新声明卡片与焦点环相关派生变量。 */
  it('卡片与焦点环在局部重新解析主题变量', () => {
    const el = host()
    applyScopedTheme(el, 'emerald')
    expect(el.style.getPropertyValue('--border-focus')).toBe(
      'var(--accent-primary)',
    )
    expect(el.style.getPropertyValue('--card-bg')).toBe('var(--surface-panel)')
    expect(el.style.getPropertyValue('--card-border')).toBe(
      'var(--border-default)',
    )
    expect(el.style.getPropertyValue('--card-border-hover')).toBe(
      'var(--border-hover)',
    )
    expect(el.style.getPropertyValue('--card-corner-color')).toBe(
      'var(--fx-corner-color)',
    )
  })

  /** 验证局部非十六进制令牌会阻断祖先 RGB 伴生值继承。 */
  it('半透明局部 token 不继承祖先不透明颜色的 RGB 伴生值', () => {
    applyTheme(document.documentElement, 'light')
    const el = host()
    applyScopedTheme(el, 'dark-tech')
    expect(el.style.getPropertyValue('--surface-panel-rgb')).toBe('initial')
    applyScopedTheme(el, null)
    expect(el.style.getPropertyValue('--surface-panel-rgb')).toBe('')
  })

  /** 验证清除局部主题覆盖后恢复继承祖先主题且保留无关样式。 */
  it('取消覆盖后跟随祖先的当前主题，保留布局与无关变量', () => {
    applyTheme(document.documentElement, 'light')
    const el = host()
    document.body.append(el)
    el.style.width = '1920px'
    el.style.color = 'var(--accent-primary)'
    el.style.setProperty('--local-layout', '40px')
    applyScopedTheme(el, 'emerald')

    applyTheme(document.documentElement, 'lava-amber')
    expect(getComputedStyle(el).color).toBe('#2ee6a6')
    applyScopedTheme(el, null)

    expect(getComputedStyle(el).color).toBe('#ff8a3d')
    expect(injected(el)).toEqual({})
    expect(el.style.getPropertyValue('--card-bg')).toBe('')
    expect(el.style.getPropertyValue('--border-focus')).toBe('')
    expect(el.style.colorScheme).toBe('')
    expect(el.style.width).toBe('1920px')
    expect(el.style.getPropertyValue('--local-layout')).toBe('40px')
  })

  /** 验证每套内置主题在局部应用时均不继承其他主题的附加变量。 */
  it.each(listThemes())('$name 不继承其它主题的附加变量', (theme) => {
    applyTheme(document.documentElement, 'light')
    const el = host()
    applyScopedTheme(el, 'light')
    applyScopedTheme(el, theme.id)
    for (const name of EXTRA_VARS) {
      expect(el.style.getPropertyValue(name)).not.toBe('')
    }
    expect(el.style.getPropertyValue('--card-corner-display')).toBe(
      theme.mode === 'light' ? 'none' : 'block',
    )
  })

  /** 验证相邻与嵌套局部主题相互独立且内层解除覆盖后继承外层。 */
  it('相邻与嵌套局部主题各自生效，内层恢复继承外层', () => {
    const outer = host()
    const inner = host()
    const sibling = host()
    outer.append(inner)
    document.body.append(outer, sibling)
    inner.style.color = 'var(--accent-primary)'
    sibling.style.color = 'var(--accent-primary)'
    applyScopedTheme(outer, 'emerald')
    applyScopedTheme(inner, 'light')
    applyScopedTheme(sibling, 'lava-amber')

    expect(getComputedStyle(inner).color).toBe('#0098c8')
    expect(getComputedStyle(sibling).color).toBe('#ff8a3d')
    applyScopedTheme(inner, null)
    expect(getComputedStyle(inner).color).toBe('#2ee6a6')
  })

  /** 验证未知局部主题回退为默认深色且重复设置与清理保持幂等。 */
  it('未知主题按默认深色注入，重复设置与取消都幂等', () => {
    const el = host()
    applyScopedTheme(el, 'no-such-theme')
    expect(el.style.getPropertyValue('--accent-primary')).toBe('#00cefc')
    const first = el.style.cssText
    applyScopedTheme(el, 'dark-tech')
    expect(el.style.cssText).toBe(first)
    applyScopedTheme(el, null)
    applyScopedTheme(el, null)
    expect(el.style.cssText).toBe('')
  })
})

/** 创建用于承载内联主题变量的测试容器元素。 */
function host(): HTMLElement {
  return document.createElement('div')
}

/**
 * 收集元素上当前已写入的全部主题相关内联变量。
 * @param el 待检查的宿主元素
 */
function injected(el: HTMLElement): Record<string, string> {
  const names = [
    ...THEME_VARS,
    ...THEME_VARS.map((name) => `${name}-rgb`),
    ...EXTRA_VARS,
  ]
  const found: Record<string, string> = {}
  for (const name of names) {
    const value = el.style.getPropertyValue(name)
    if (value !== '') found[name] = value
  }
  return found
}

/** 验证默认深色主题应用后元素上不残留主题内联覆盖。 */
describe('默认深色的注入结果', () => {
  /** 验证默认、空值与未知主题应用后不写入任何主题内联变量。 */
  it.each([DEFAULT_THEME_ID, null, 'no-such-theme'])(
    'applyTheme(el, %s) 后元素上不留任何主题变量',
    (id) => {
      const el = host()
      applyTheme(el, id)
      expect(injected(el)).toEqual({})
    },
  )

  /** 验证从非默认主题切回默认深色时清空先前写入的全部变量。 */
  it('从彩色主题切回默认深色时逐项清空', () => {
    const el = host()
    applyTheme(el, 'emerald')
    expect(Object.keys(injected(el)).length).toBeGreaterThan(0)

    applyTheme(el, DEFAULT_THEME_ID)
    expect(injected(el)).toEqual({})
  })

  /** 验证应用默认深色时会清除预先存在的 RGB 伴生变量。 */
  it('外部预置的伴生变量也被清掉', () => {
    const el = host()
    el.style.setProperty('--accent-primary-rgb', '1, 2, 3')
    applyTheme(el, DEFAULT_THEME_ID)
    expect(el.style.getPropertyValue('--accent-primary-rgb')).toBe('')
  })
})

/** 验证主题附加变量切换与重复应用时的幂等性。 */
describe('extraVars 的幂等', () => {
  /** 验证切换至缺少对应键的主题时会移除旧主题附加变量。 */
  it('切到没有该键的主题时上一套的 extraVars 被清掉', () => {
    const el = host()
    applyTheme(el, 'light')
    expect(el.style.getPropertyValue('--card-corner-display')).toBe('none')

    applyTheme(el, 'emerald')
    expect(el.style.getPropertyValue('--card-corner-display')).toBe('')
    expect(el.style.getPropertyValue('--neutral-fg-rgb')).toBe('234, 255, 247')
  })

  /** 验证切回默认深色时清空所有附加变量。 */
  it('切到默认深色时 extraVars 全部回落', () => {
    const el = host()
    applyTheme(el, 'light')
    applyTheme(el, DEFAULT_THEME_ID)
    expect(el.style.getPropertyValue('--neutral-fg-rgb')).toBe('')
    expect(el.style.getPropertyValue('--card-corner-display')).toBe('')
  })

  /** 验证重复应用同一主题后的内联变量结果保持一致。 */
  it('重复注入同一套主题结果不变', () => {
    const el = host()
    applyTheme(el, 'lava-amber')
    const once = injected(el)
    applyTheme(el, 'lava-amber')
    expect(injected(el)).toEqual(once)
  })

  /** 验证经其他主题切回原主题后的内联变量结果保持一致。 */
  it('绕一圈切回同一套主题结果不变', () => {
    const el = host()
    applyTheme(el, 'cobalt-deep')
    const before = injected(el)
    applyTheme(el, 'light')
    applyTheme(el, 'cobalt-deep')
    expect(injected(el)).toEqual(before)
  })
})

/** 验证 RGB 伴生变量随颜色取值格式同步写入或移除。 */
describe('`-rgb` 伴生变量', () => {
  /** 验证十六进制颜色值会同步生成 RGB 三元组伴生变量。 */
  it('hex 取值同步写出三元组', () => {
    const el = host()
    applyTheme(el, 'emerald')
    expect(el.style.getPropertyValue('--accent-primary-rgb')).toBe(
      '46, 230, 166',
    )
    expect(el.style.getPropertyValue('--state-danger-rgb')).toBe('255, 95, 107')
  })

  /** 验证 rgba 颜色值会移除旧的 RGB 伴生变量。 */
  it('rgba 取值把伴生三元组移除', () => {
    const el = host()
    el.style.setProperty('--border-default-rgb', '1, 2, 3')
    applyTheme(el, 'emerald')
    expect(el.style.getPropertyValue('--border-default')).toBe(
      'rgba(46, 230, 166, 0.2)',
    )
    expect(el.style.getPropertyValue('--border-default-rgb')).toBe('')
  })

  /** 验证非颜色取值不会生成 RGB 伴生变量。 */
  it('阴影这类非颜色取值不产生伴生变量', () => {
    const el = host()
    applyTheme(el, 'light')
    expect(el.style.getPropertyValue('--fx-shadow-menu-rgb')).toBe('')
  })
})

/** 验证宿主元素 colorScheme 与当前主题明暗模式保持一致。 */
describe('color-scheme 跟着 mode 走', () => {
  /** 验证应用浅色主题时写入 light。 */
  it('浅色主题写 light', () => {
    const el = host()
    applyTheme(el, 'light')
    expect(el.style.colorScheme).toBe('light')
  })

  /** 验证切回深色主题时写入 dark。 */
  it('切回深色主题写 dark', () => {
    const el = host()
    applyTheme(el, 'light')
    applyTheme(el, 'nebula-violet')
    expect(el.style.colorScheme).toBe('dark')
  })

  /** 验证应用默认深色主题时也显式写入 dark。 */
  it('默认深色也显式写 dark', () => {
    const el = host()
    applyTheme(el, DEFAULT_THEME_ID)
    expect(el.style.colorScheme).toBe('dark')
  })
})

/** 验证十六进制颜色转 RGB 三元组字符串的解析行为。 */
describe('hexToRgbTriplet', () => {
  /** 验证合法三位与六位十六进制颜色均被正确转换。 */
  it.each([
    ['#00cefc', '0, 206, 252'],
    ['#FFFFFF', '255, 255, 255'],
    ['#fff', '255, 255, 255'],
    ['#0a1', '0, 170, 17'],
    ['  #010d1e  ', '1, 13, 30'],
  ])('%s → %s', (input, expected) => {
    expect(hexToRgbTriplet(input)).toBe(expected)
  })

  /** 验证非十六进制输入均返回 null。 */
  it.each([
    'rgba(0, 0, 0, 0.5)',
    'red',
    '#12345',
    '#',
    '',
    '0 12px 32px rgba(0, 0, 0, 0.45)',
  ])('非 hex 的 %s 返回 null', (input) => {
    expect(hexToRgbTriplet(input)).toBeNull()
  })
})

/** 验证内置主题注册数量、顺序、默认项及查询回退契约。 */
describe('主题注册表', () => {
  /** 验证内置主题共八套且标识互不重复。 */
  it('内置 8 套且 id 互不重复', () => {
    const themes = listThemes()
    expect(themes).toHaveLength(8)
    expect(new Set(themes.map((theme) => theme.id)).size).toBe(8)
  })

  /** 验证主题列表顺序以默认深色主题置首。 */
  it('下拉顺序以默认深色打头', () => {
    expect(listThemes().map((theme) => theme.id)).toEqual([
      'dark-tech',
      'light',
      'naive-green',
      'nebula-violet',
      'emerald',
      'lava-amber',
      'cobalt-deep',
      'cockpit-glass',
    ])
  })

  /** 验证默认主题标识指向唯一根默认深色主题。 */
  it('DEFAULT_THEME_ID 指向唯一一套 isRootDefault 的深色主题', () => {
    const fallback = getTheme(DEFAULT_THEME_ID)
    expect(fallback.id).toBe(DEFAULT_THEME_ID)
    expect(fallback.mode).toBe('dark')
    expect(listThemes().filter((theme) => theme.isRootDefault)).toEqual([
      fallback,
    ])
  })

  /** 验证空值或未知主题标识均回退为默认深色主题。 */
  it.each([null, undefined, '', 'no-such-theme'])(
    'getTheme(%s) 回退默认深色',
    (id) => {
      expect(getTheme(id).id).toBe(DEFAULT_THEME_ID)
    },
  )

  /** 验证已知主题标识可查回对应主题定义。 */
  it('已知 id 取到对应主题', () => {
    expect(getTheme('light').mode).toBe('light')
    expect(getTheme('lava-amber').name).toBe('熔岩橙')
  })
})
