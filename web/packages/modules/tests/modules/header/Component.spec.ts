/**
 * @fileoverview 验证页头组件的外壳渲染、外观变量、装饰开关、底图层与分区页头契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/header/Component.vue'
import headerManifest from '../../../src/modules/header/manifest'
import { configDefaults } from '../../../src/shared/config'

const CHILD = '<b class="child">时钟子节点</b>' // 演示插槽子节点标记

/**
 * 挂载页头组件并注入默认插槽子节点。
 * @param config 页头配置对象
 */
function render(config: Record<string, unknown>) {
  return mount(Component, {
    props: { config, values: {} },
    slots: { default: CHILD },
  })
}

/** 校验页头外壳插槽与默认渲染一致性。 */
describe('页头外壳', () => {
  /** 确认子节点渲染在默认插槽容器内。 */
  it('子节点渲染在默认插槽里', () => {
    const wrapper = render({})

    expect(wrapper.get('.dt-header__content .child').text()).toBe('时钟子节点')
  })

  /** 确认页头壳不包含标题条且忽略遗留标题配置。 */
  it('壳里没有标题条，存量配置里遗留的开关也长不回来', () => {
    const wrapper = render({ showTitle: true, title: '光伏大屏' })

    expect(wrapper.find('.dt-header__bar').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('光伏大屏')
  })

  /** 确认空配置与清单缺省配置的渲染结果完全一致。 */
  it('空配置与清单缺省摊出来的配置渲染逐字相同', () => {
    const fromEmpty = render({}).html()
    const fromDefaults = render(configDefaults(headerManifest.configSchema))

    expect(fromDefaults.html()).toBe(fromEmpty)
  })
})

/** 校验页头内边距、强调色与背景色样式注入。 */
describe('页头外观', () => {
  /** 确认容器内边距配置应用到内容区样式。 */
  it('内边距落到内容区', () => {
    const wrapper = render({ __container: { pad: 20 } })

    expect(wrapper.get('.dt-header__content').attributes('style')).toContain(
      'padding: 20px',
    )
  })

  /** 确认缺失容器布局配置时使用默认内边距。 */
  it('缺内部布局时用缺省内边距', () => {
    const wrapper = render({})

    expect(wrapper.get('.dt-header__content').attributes('style')).toContain(
      'padding: 8px',
    )
  })

  /** 确认强调色为空或纯空白时回落到主强调色变量。 */
  it('强调色清空或只剩空白时回落主色', () => {
    for (const accent of ['', '  ']) {
      const wrapper = render({ accent })

      expect(wrapper.get('.dt-header').attributes('style')).toContain(
        '--dt-header-accent: var(--accent-primary)',
      )
    }
  })

  /** 确认自定义强调色写入外壳样式变量。 */
  it('强调色写进外壳的自定义属性', () => {
    const wrapper = render({ accent: 'var(--state-warning)' })

    expect(wrapper.get('.dt-header').attributes('style')).toContain(
      '--dt-header-accent: var(--state-warning)',
    )
  })

  /** 确认背景色为空时不输出背景样式。 */
  it('背景留空时不写背景样式', () => {
    const wrapper = render({ background: '' })

    expect(wrapper.get('.dt-header').attributes('style')).not.toContain(
      'background',
    )
  })

  /** 确认自定义背景色仅输出底色声明。 */
  it('填了背景只写底色，不碰花纹层', () => {
    const wrapper = render({ background: 'var(--surface-panel)' })

    expect(wrapper.get('.dt-header').attributes('style')).toContain(
      'background-color: var(--surface-panel)',
    )
  })
})

/** 校验页头风格修饰类、扫描线、扫光与底线装饰行为。 */
describe('页头的花纹、扫光与装饰', () => {
  /** 确认风格取值生成对应修饰类且未知值回落默认档。 */
  it('风格写成修饰类，脏值回落默认档', () => {
    expect(render({ variant: 'podium' }).get('.dt-header').classes()).toContain(
      'dt-header--podium',
    )
    expect(render({ variant: 'wobble' }).get('.dt-header').classes()).toContain(
      'dt-header--default',
    )
  })

  /** 确认扫描线默认启用并在素净风格下关闭。 */
  it('CRT 扫描线默认开，素净风格下强制关掉', () => {
    expect(render({}).get('.dt-header').classes()).toContain('dt-scanlines')
    expect(
      render({ variant: 'plain' }).get('.dt-header').classes(),
    ).not.toContain('dt-scanlines')
  })

  /** 确认扫光层按开关呈现且素净风格下始终隐藏。 */
  it('扫光默认不开；开了才有那一层，素净风格下照样没有', () => {
    expect(render({}).find('.dt-header__scan').exists()).toBe(false)
    expect(render({ scan: true }).find('.dt-header__scan').exists()).toBe(true)
    expect(
      render({ scan: true, variant: 'plain' })
        .find('.dt-header__scan')
        .exists(),
    ).toBe(false)
  })

  /** 确认扫光尺寸与周期变量仅在开启扫光时写入。 */
  it('扫光的宽度周期颜色只在开着时注入', () => {
    const off = render({ scanWidth: 50 }).get('.dt-header').attributes('style')
    const on = render({ scan: true, scanWidth: 50, scanDuration: 9 })
      .get('.dt-header')
      .attributes('style')

    expect(off).not.toContain('--dt-scan-w')
    expect(on).toContain('--dt-scan-w: 50%')
    expect(on).toContain('--dt-scan-dur: 9s')
  })

  /** 确认默认渲染横线装饰且无装饰模式不渲染装饰层。 */
  it('装饰默认是横线，选「无」就不画那一层', () => {
    expect(render({}).find('.dt-header__deco--bars').exists()).toBe(true)
    expect(render({ deco: 'none' }).find('.dt-header__deco').exists()).toBe(
      false,
    )
  })

  /** 确认底线内缩为零不注入且超上限值被钳制。 */
  it('底线内缩 0 不注入，超过上限夹到 49', () => {
    const none = render({}).get('.dt-header').attributes('style')
    const over = render({ glowLineInset: 80 })
      .get('.dt-header')
      .attributes('style')

    expect(none).not.toContain('--dt-glowline-inset')
    expect(over).toContain('--dt-glowline-inset: 49%')
  })

  /** 确认底线外发光仅在显式关闭时注入禁用值。 */
  it('底线外发光只在关掉时注入 none', () => {
    expect(render({}).get('.dt-header').attributes('style')).not.toContain(
      '--dt-glowline-shadow',
    )
    expect(
      render({ glowLineGlow: false }).get('.dt-header').attributes('style'),
    ).toContain('--dt-glowline-shadow: none')
  })
})

/** 校验页头底图层的显隐、格式与轮廓裁剪规则。 */
describe('页头底图层', () => {
  /** 确认从翼台切换至新轮廓时隐藏内置装饰图并保留业务底图。 */
  it('从旧翼台切换时收起内置装饰图，业务底图仍可见', () => {
    const builtIn = 'var(--fx-decor-topbg) center bottom / 100% 100% no-repeat'
    expect(
      render({ variant: 'terrace', bgImage: builtIn })
        .find('.dt-header__bg')
        .exists(),
    ).toBe(false)
    expect(
      render({ variant: 'podium', bgImage: builtIn })
        .find('.dt-header__bg')
        .exists(),
    ).toBe(true)
    expect(
      render({ variant: 'terrace', bgImage: '/plant.png' })
        .find('.dt-header__bg')
        .exists(),
    ).toBe(true)
  })

  /** 确认无底图且非翼台风格时不渲染底图层。 */
  it('没填底图、也不是翼台时不出这一层', () => {
    expect(render({}).find('.dt-header__bg').exists()).toBe(false)
  })

  /** 确认普通图片地址被格式化为整宽贴底背景声明。 */
  it('图片地址包成整宽贴底的横幅', () => {
    const style = render({ bgImage: '/a.png' })
      .get('.dt-header')
      .attributes('style')

    expect(style).toContain('center bottom / 100% 100% no-repeat')
  })

  /** 确认 CSS 背景简写值原样透传而不追加 url 包裹。 */
  it('CSS 简写原样透传，不再包一层 url()', () => {
    const style = render({ bgImage: 'var(--fx-decor-topbg) center bottom' })
      .get('.dt-header')
      .attributes('style')

    expect(style).toContain('--dt-header-bg: var(--fx-decor-topbg)')
    expect(style).not.toContain('url(')
  })

  /** 确认翼台底图轮廓修饰类仅在未设置自定义底图时生效。 */
  it('翼台轮廓只在没自带底图时上身', () => {
    expect(
      render({ variant: 'podium' }).get('.dt-header__bg').classes(),
    ).toContain('dt-header__bg--podium')
    expect(
      render({ variant: 'podium', bgImage: '/a.png' })
        .get('.dt-header__bg')
        .classes(),
    ).not.toContain('dt-header__bg--podium')
  })
})

/** 校验扫光层级置顶开关对应的修饰类。 */
describe('扫光的层级开关', () => {
  /** 确认置顶开关仅切换扫光元素上的置顶修饰类。 */
  it('置顶开关只改修饰类，两档都在同一层元素上', () => {
    expect(
      render({ scan: true, scanAbove: true }).get('.dt-header__scan').classes(),
    ).toContain('dt-header__scan--above')
    expect(
      render({ scan: true, scanAbove: false })
        .get('.dt-header__scan')
        .classes(),
    ).not.toContain('dt-header__scan--above')
  })
})

/** 校验分区页头各轮廓变体的背景绘制与参数约束。 */
describe('分区页头', () => {
  /** 确认各分区轮廓独立绘制背景并复用原插槽子节点。 */
  it.each(['terrace', 'folio', 'horizon'])(
    '%s 独立绘制背景，沿用原子节点',
    (variant) => {
      const wrapper = render({
        variant,
        deco: 'diamond',
        scan: true,
        scanlines: true,
        bgImage: '/panel.png',
        __container: { pad: 17 },
      })
      const design = wrapper.get('.dt-header__design')
      expect(wrapper.classes()).toContain(`dt-header--${variant}`)
      expect(design.attributes('aria-hidden')).toBe('true')
      expect(wrapper.classes()).not.toContain('dt-scanlines')
      expect(wrapper.find('.dt-header__scan').exists()).toBe(false)
      expect(wrapper.find('.dt-header__deco').exists()).toBe(false)
      expect(wrapper.get('.dt-header__bg').attributes('aria-hidden')).toBe(
        'true',
      )
      const content = wrapper.get('.dt-header__content')
      expect(content.attributes('style')).toContain('padding: 17px')
      expect(content.get('.child').text()).toBe('时钟子节点')
    },
  )

  /** 确认切换风格时更新双色和浓度并保持子节点实例不变。 */
  it('切换风格时更新双色与浓度，并保留子节点的实例', async () => {
    const wrapper = render({ variant: 'terrace' })
    const child = wrapper.get('.child').element
    await wrapper.setProps({
      config: {
        variant: 'folio',
        accent: 'red',
        secondaryAccent: 'purple',
        surfaceStrength: 42,
      },
    })
    const design = wrapper.get('.dt-header__design')
    expect(wrapper.attributes('style')).toContain('--dt-header-accent: red')
    expect(design.attributes('style')).toContain(
      '--dt-header-secondary: purple',
    )
    expect(design.attributes('style')).toContain('opacity: 0.42')
    await wrapper.setProps({ config: { variant: 'plain' } })
    expect(wrapper.find('.dt-header__design').exists()).toBe(false)
    expect(wrapper.get('.child').element).toBe(child)
  })

  /** 确认装饰浓度数值被限定在 0 到 1 的透明度区间。 */
  it.each([
    [undefined, 0.7],
    [0, 0],
    [-1, 0],
    [101, 1],
  ])('将装饰浓度 %s 限定为 %s', (surfaceStrength, opacity) => {
    const design = render({ variant: 'horizon', surfaceStrength }).get(
      '.dt-header__design',
    )
    expect(design.attributes('style')).toContain(`opacity: ${String(opacity)}`)
    expect(design.attributes('style')).toContain(
      '--dt-header-secondary: var(--accent-secondary)',
    )
  })
})
