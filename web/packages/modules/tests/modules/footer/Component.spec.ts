/**
 * @fileoverview 验证页脚组件的插槽容器、外壳外观变量与观感配置契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/footer/Component.vue'
import footerManifest from '../../../src/modules/footer/manifest'
import { configDefaults } from '../../../src/shared/config'
import { resolveContentInset } from '../../../src/shared/container'

const CHILD = '<b class="child">版权子节点</b>' // 测试用默认插槽内容

/**
 * 挂载页脚组件并注入测试子节点。
 * @param config 页脚模块配置
 */
function render(config: Record<string, unknown>) {
  return mount(Component, {
    props: { config, values: {} },
    slots: { default: CHILD },
  })
}

/** 校验页脚外壳结构、无标题条约束与默认配置一致性。 */
describe('页脚外壳', () => {
  /** 校验子节点挂载于默认插槽容器内。 */
  it('子节点渲染在默认插槽里', () => {
    const wrapper = render({})

    expect(wrapper.get('.dt-footer__content .child').text()).toBe('版权子节点')
  })

  /** 校验遗留标题配置不会渲染标题条。 */
  it('壳里没有标题条，存量配置里遗留的开关也长不回来', () => {
    const wrapper = render({ showTitle: true, title: '运行状态' })

    expect(wrapper.find('.dt-footer__bar').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('运行状态')
  })

  /** 校验遗留标题开关不影响内容区内缩计算。 */
  it('遗留的标题条开关也不占内容区的位', () => {
    const config = { showTitle: true }

    expect(resolveContentInset(config, footerManifest).top).toBe(8)
  })

  /** 校验空配置与清单默认配置渲染结果一致。 */
  it('空配置与清单缺省摊出来的配置渲染逐字相同', () => {
    const fromEmpty = render({}).html()
    const fromDefaults = render(configDefaults(footerManifest.configSchema))

    expect(fromDefaults.html()).toBe(fromEmpty)
  })
})

/** 校验页脚内边距、强调色、背景与点阵样式契约。 */
describe('页脚外观', () => {
  /** 校验容器内边距配置作用于内容区。 */
  it('内边距落到内容区', () => {
    const wrapper = render({ __container: { pad: 20 } })

    expect(wrapper.get('.dt-footer__content').attributes('style')).toContain(
      'padding: 20px',
    )
  })

  /** 校验未配置容器布局时使用默认内边距。 */
  it('缺内部布局时用缺省内边距', () => {
    const wrapper = render({})

    expect(wrapper.get('.dt-footer__content').attributes('style')).toContain(
      'padding: 8px',
    )
  })

  /** 校验空白强调色回落到主题主色变量。 */
  it('强调色清空或只剩空白时回落主色', () => {
    for (const accent of ['', '  ']) {
      const wrapper = render({ accent })

      expect(wrapper.get('.dt-footer').attributes('style')).toContain(
        '--dt-footer-accent: var(--accent-primary)',
      )
    }
  })

  /** 校验合法强调色写入外壳自定义属性。 */
  it('强调色写进外壳的自定义属性', () => {
    const wrapper = render({ accent: 'var(--state-warning)' })

    expect(wrapper.get('.dt-footer').attributes('style')).toContain(
      '--dt-footer-accent: var(--state-warning)',
    )
  })

  /** 校验非字符串强调色回落到主题主色变量。 */
  it('强调色留空时回落主色，而不是把变量注入成空值', () => {
    const wrapper = render({ accent: 42 })

    expect(wrapper.get('.dt-footer').attributes('style')).toContain(
      '--dt-footer-accent: var(--accent-primary)',
    )
  })

  /** 校验未配置背景色和底图时不渲染底色与底图层。 */
  it('背景色与背景底图都留空时，底色不注入、底图那一层也不出', () => {
    const wrapper = render({})

    expect(wrapper.get('.dt-footer').attributes('style')).not.toContain(
      'background-color',
    )
    expect(wrapper.find('.dt-footer__bg').exists()).toBe(false)
  })

  /** 校验显式配置背景色时输出对应样式。 */
  it('填了背景才写背景色', () => {
    const wrapper = render({ background: 'var(--surface-panel)' })

    expect(wrapper.get('.dt-footer').attributes('style')).toContain(
      'background-color: var(--surface-panel)',
    )
  })

  /** 校验仅配置底图时不附带写入背景色。 */
  it('只填了背景底图时不连带写死背景色', () => {
    const style =
      render({
        backgroundImage: 'linear-gradient(var(--accent-primary), transparent)',
      })
        .get('.dt-footer')
        .attributes('style') ?? ''

    expect(style).toContain('--dt-footer-bg: linear-gradient')
    expect(style).not.toContain('background-color')
  })

  /** 校验图片路径与 CSS 背景简写按各自规则映射。 */
  it('图片地址包成铺满整条的横幅，CSS 简写则原样透传', () => {
    const url = render({ backgroundImage: '/a.png' })
      .get('.dt-footer')
      .attributes('style')
    const css = render({ backgroundImage: 'var(--fx-decor-topbg) center' })
      .get('.dt-footer')
      .attributes('style')

    expect(url).toContain('center bottom / 100% 100% no-repeat')
    expect(css).toContain('--dt-footer-bg: var(--fx-decor-topbg)')
    expect(css).not.toContain('url(')
  })

  /** 校验点阵底纹按开关控制渲染类名。 */
  it('缺省不铺点阵，开了才铺', () => {
    expect(render({}).get('.dt-footer__content').classes()).not.toContain(
      'dt-footer__content--dotted',
    )
    expect(
      render({ showDotGrid: true }).get('.dt-footer__content').classes(),
    ).toContain('dt-footer__content--dotted')
  })
})

/** 校验页脚分隔线粗细与扫光浓度等观感变量契约。 */
describe('页脚可配的观感', () => {
  /**
   * 读取渲染后页脚外壳的内联样式字符串。
   * @param config 页脚模块配置
   */
  function shellStyle(config: Record<string, unknown>): string {
    return render(config).get('.dt-footer').attributes('style') ?? ''
  }

  /** 校验空配置输出默认分隔线与扫光变量。 */
  it('空配置注入的观感变量就是页脚现值', () => {
    const style = shellStyle({})

    expect(style).toContain('--dt-footer-divider-w: 1px')
    expect(style).toContain('--dt-footer-sweep-opacity: 60%')
  })

  /** 校验分隔线粗细支持自定义像素值与零值。 */
  it('分隔线粗细可配，0 就是不画线', () => {
    expect(shellStyle({ dividerWidth: 3 })).toContain(
      '--dt-footer-divider-w: 3px',
    )
    expect(shellStyle({ dividerWidth: 0 })).toContain(
      '--dt-footer-divider-w: 0px',
    )
  })

  /** 校验非法分隔线粗细值回落默认宽度。 */
  it('分隔线粗细是脏值时回落 1px', () => {
    expect(shellStyle({ dividerWidth: '3' })).toContain(
      '--dt-footer-divider-w: 1px',
    )
  })

  /** 校验扫光浓度以整数百分比形式写入样式变量。 */
  it('扫光浓度按百分比注入，浮点尾数不外泄', () => {
    expect(shellStyle({ sweepOpacity: 0.35 })).toContain(
      '--dt-footer-sweep-opacity: 35%',
    )
  })

  /** 校验扫光浓度为零时挂载退场修饰类。 */
  it('浓度归零时整条扫光伪元素退场', () => {
    expect(render({}).get('.dt-footer').classes()).not.toContain(
      'dt-footer--sweepless',
    )
    expect(render({ sweepOpacity: 0 }).get('.dt-footer').classes()).toContain(
      'dt-footer--sweepless',
    )
  })
})
