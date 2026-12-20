/**
 * @fileoverview 验证容器组件的插槽渲染、标题条显隐、内容区内缩与观感配置契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/container/Component.vue'
import manifest from '../../../src/modules/container/manifest'
import { configDefaults } from '../../../src/shared/config'
import { resolveContentInset } from '../../../src/shared/container'

const CHILD = '<b class="child">读数子节点</b>' // 测试用子节点标记

/**
 * 挂载带默认插槽子节点的容器组件。
 * @param config 容器配置对象
 */
function render(config: Record<string, unknown>) {
  return mount(Component, {
    props: { config, values: {} },
    slots: { default: CHILD },
  })
}

/** 容器外壳与标题条对齐测试。 */
describe('容器外壳', () => {
  /** 验证子节点渲染在默认插槽内。 */
  it('子节点渲染在默认插槽里', () => {
    const wrapper = render({})

    expect(wrapper.get('.dt-container__content .child').text()).toBe(
      '读数子节点',
    )
  })

  /** 验证开启标题条时显示标题文字。 */
  it('开了标题条才画，并显示标题文字', () => {
    const wrapper = render({ showTitle: true, title: '一号机组' })

    expect(wrapper.get('.dt-container__title').text()).toBe('一号机组')
  })

  /** 验证缺少标题开关时与内容区内缩保持一致。 */
  it('缺 showTitle 一律按没有标题条算，与内容区内缩同口径', () => {
    const wrapper = render({})

    expect(wrapper.find('.dt-container__bar').exists()).toBe(false)
    expect(resolveContentInset({}, manifest).top).toBe(8)
  })

  /** 验证开启标题条时显示与内缩同步增加高度。 */
  it('开了标题条时两边一起多让出 28px', () => {
    const config = { showTitle: true, __container: { pad: 12 } }

    expect(render(config).find('.dt-container__bar').exists()).toBe(true)
    expect(resolveContentInset(config, manifest).top).toBe(40)
  })

  /** 验证非法标题开关值按关闭处理。 */
  it('showTitle 存成字符串这类脏值按关着算，不让几何两边分裂', () => {
    const config = { showTitle: 'true' }

    expect(render(config).find('.dt-container__bar').exists()).toBe(false)
    expect(resolveContentInset(config, manifest).top).toBe(8)
  })
})

/** 容器外观与背景样式测试。 */
describe('容器外观', () => {
  /** 验证内边距配置作用于内容区。 */
  it('内边距落到内容区', () => {
    const wrapper = render({ __container: { pad: 20 } })

    expect(wrapper.get('.dt-container__content').attributes('style')).toContain(
      'padding: 20px',
    )
  })

  /** 验证异常内边距配置回落至默认值。 */
  it('内部布局是脏值时回落缺省内边距', () => {
    const wrapper = render({ __container: { pad: 'wide' } })

    expect(wrapper.get('.dt-container__content').attributes('style')).toContain(
      'padding: 8px',
    )
  })

  /** 验证空值强调色回落为主色。 */
  it('强调色清空或只剩空白时回落主色', () => {
    for (const accent of ['', '  ']) {
      const wrapper = render({ accent })

      expect(wrapper.get('.dt-container').attributes('style')).toContain(
        '--dt-container-accent: var(--accent-primary)',
      )
    }
  })

  /** 验证强调色写入外壳样式变量。 */
  it('强调色写进外壳的自定义属性', () => {
    const wrapper = render({ accent: 'var(--state-success)' })

    expect(wrapper.get('.dt-container').attributes('style')).toContain(
      '--dt-container-accent: var(--state-success)',
    )
  })

  /** 验证背景色与背景图均为空时不注入背景样式。 */
  it('背景色与背景图都留空时一个都不注入', () => {
    const style = render({}).get('.dt-container').attributes('style') ?? ''

    expect(style).not.toContain('background')
  })

  /** 验证仅配置背景图时不注入背景色。 */
  it('只填了背景图时不连带写死背景色', () => {
    const wrapper = render({
      backgroundImage: 'linear-gradient(var(--accent-primary), transparent)',
    })
    const style = wrapper.get('.dt-container').attributes('style') ?? ''

    expect(style).toContain('background-image: linear-gradient')
    expect(style).not.toContain('background-color')
  })

  /** 验证渐变等样式值背景图不强制覆盖平铺属性。 */
  it('CSS 值那条路不替它钉铺法', () => {
    const wrapper = render({
      backgroundImage: 'linear-gradient(var(--accent-primary), transparent)',
    })
    const style = wrapper.get('.dt-container').attributes('style') ?? ''

    expect(style).not.toContain('background-size')
    expect(style).not.toContain('background-repeat')
  })

  /** 验证图片地址被包装并以覆盖不平铺方式展示。 */
  it('图片地址包成 url() 并按 cover 居中盖满', () => {
    const wrapper = render({ backgroundImage: '/media/plant.png' })
    const style = wrapper.get('.dt-container').attributes('style') ?? ''

    expect(style).toContain('background-image: url("/media/plant.png")')
    expect(style).toContain('background-size: cover')
    expect(style).toContain('background-repeat: no-repeat')
  })

  /** 验证点阵背景的默认开启与关闭行为。 */
  it('缺省铺点阵，关掉后不再铺', () => {
    expect(render({}).get('.dt-container__content').classes()).toContain(
      'dt-container__content--dotted',
    )
    expect(
      render({ showDotGrid: false }).get('.dt-container__content').classes(),
    ).not.toContain('dt-container__content--dotted')
  })
})

/** 容器可配观感变量测试。 */
describe('容器可配的观感', () => {
  /**
   * 读取渲染后容器外壳的内联样式字符串。
   * @param config 容器配置对象
   */
  function shellStyle(config: Record<string, unknown>): string {
    return render(config).get('.dt-container').attributes('style') ?? ''
  }

  /** 验证空配置输出默认观感变量。 */
  it('空配置注入的观感变量就是容器现值', () => {
    const style = shellStyle({})

    expect(style).toContain('--dt-container-radius: 4px')
    expect(style).toContain('--dt-container-border-w: 0px')
    expect(style).toContain('--dt-container-dot-size: 1px')
    expect(style).toContain('--dt-container-dot-gap: 16px')
    expect(style).toContain('--dt-container-dot-opacity: 12%')
  })

  /** 验证空配置与清单默认值生成一致的观感变量。 */
  it('空配置与清单缺省摊出来的配置注入同一份观感变量', () => {
    const fromDefaults = shellStyle(configDefaults(manifest.configSchema))

    expect(fromDefaults).toBe(shellStyle({}))
  })

  /** 验证圆角配置及异常值回落。 */
  it('圆角可配，脏值回落 4px', () => {
    expect(shellStyle({ radius: 12 })).toContain('--dt-container-radius: 12px')
    expect(shellStyle({ radius: '12' })).toContain('--dt-container-radius: 4px')
  })

  /** 验证描边关闭时线宽保持为零。 */
  it('描边关着时线宽恒 0，粗细旋钮不生效', () => {
    expect(shellStyle({ borderWidth: 4 })).toContain(
      '--dt-container-border-w: 0px',
    )
    expect(shellStyle({ showBorder: false, borderWidth: 4 })).toContain(
      '--dt-container-border-w: 0px',
    )
  })

  /** 验证描边开启时应用默认或指定线宽。 */
  it('开了描边才有线宽，缺省 1px', () => {
    expect(shellStyle({ showBorder: true })).toContain(
      '--dt-container-border-w: 1px',
    )
    expect(shellStyle({ showBorder: true, borderWidth: 2 })).toContain(
      '--dt-container-border-w: 2px',
    )
  })

  /** 验证点阵尺寸、间距与浓度映射至对应样式变量。 */
  it('点阵的点径、点距、浓度三个旋钮各自落到变量上', () => {
    const style = shellStyle({ dotSize: 2, dotGap: 24, dotOpacity: 0.35 })

    expect(style).toContain('--dt-container-dot-size: 2px')
    expect(style).toContain('--dt-container-dot-gap: 24px')
    expect(style).toContain('--dt-container-dot-opacity: 35%')
  })

  /** 验证点阵浓度按整数百分比输出且不泄漏浮点尾数。 */
  it('点阵浓度按百分比注入，浮点尾数不外泄', () => {
    expect(shellStyle({ dotOpacity: 0.07 })).toContain(
      '--dt-container-dot-opacity: 7%',
    )
    expect(shellStyle({ dotOpacity: 0 })).toContain(
      '--dt-container-dot-opacity: 0%',
    )
  })

  /** 验证点阵异常配置项逐项回落默认值。 */
  it('点阵三项是脏值时逐项回落现值', () => {
    const style = shellStyle({
      dotSize: '2',
      dotGap: null,
      dotOpacity: Number.NaN,
    })

    expect(style).toContain('--dt-container-dot-size: 1px')
    expect(style).toContain('--dt-container-dot-gap: 16px')
    expect(style).toContain('--dt-container-dot-opacity: 12%')
  })
})
