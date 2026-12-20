/**
 * @fileoverview 验证操作按钮模块的渲染结构、交互事件上抛、禁用拦截与可访问性属性契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/action-button/Component.vue'
import manifest from '../../../src/modules/action-button/manifest'
import { configDefaults } from '../../../src/shared/config'

/**
 * 按给定配置挂载操作按钮组件。
 * @param config 按钮配置对象
 */
function render(config: Record<string, unknown> = {}) {
  return mount(Component, { props: { config, values: {} } })
}

/**
 * 使用清单缺省配置并合并覆盖项后挂载操作按钮组件。
 * @param extra 需要覆盖的配置项
 */
function renderDefaults(extra: Record<string, unknown> = {}) {
  return render({ ...configDefaults(manifest.configSchema), ...extra })
}

/**
 * 读取组件已上抛的交互事件列表。
 * @param wrapper 组件挂载包装器
 */
function interactions(wrapper: ReturnType<typeof render>): unknown[] {
  return wrapper.emitted('interaction') ?? []
}

/** 按钮结构与外观变量渲染契约。 */
describe('按钮的骨架', () => {
  /** 验证流光轮廓随形状切换且点击仍由同一按钮触发。 */
  it('流光轮廓随形状切换，点击仍由同一个原生按钮触发', async () => {
    const wrapper = render({
      variant: 'contour',
      shape: 'pill',
      linkValue: 'details',
    })
    const frame = wrapper.get('.contour-frame__edge')
    expect(frame.attributes('d')).toContain('A16 16')
    await wrapper.setProps({
      config: { variant: 'contour', shape: 'cut', linkValue: 'details' },
    })
    expect(frame.attributes('d')).not.toContain('A16 16')
    await wrapper.get('button').trigger('click')
    expect(interactions(wrapper)).toEqual([
      [{ event: 'click', value: 'details' }],
    ])
  })

  /** 验证按钮使用原生 button 元素并声明 type 为 button。 */
  it('渲染的是原生 button：键盘、焦点与读屏角色都靠它', () => {
    const button = renderDefaults().get('button')

    expect(button.attributes('type')).toBe('button')
  })

  /** 验证主副文案正确渲染且副文案为空时不生成节点。 */
  it('文案与副文案各占一行，副文案留空就不画', () => {
    const wrapper = render({ text: '进入详情', subText: 'DETAIL' })

    expect(wrapper.get('.dt-button__text').text()).toBe('进入详情')
    expect(wrapper.get('.dt-button__sub').text()).toBe('DETAIL')
    expect(render({ text: '进入详情' }).find('.dt-button__sub').exists()).toBe(
      false,
    )
  })

  /** 验证仅在配置图标时渲染图标且默认尺寸随字号缩放。 */
  it('配了图标才画图标，尺寸跟着字号走', () => {
    const wrapper = render({ icon: 'arrow-right', fontSize: 20 })

    expect(wrapper.get('svg').attributes('width')).toBe('24')
    expect(render({}).find('svg').exists()).toBe(false)
  })

  /** 验证装饰刻线与扫光层仅在对应风格档位下渲染。 */
  it('只有科技风画四角刻线，只有扫光档摆动画层', () => {
    expect(render({ variant: 'hud' }).find('.dt-button__deco').exists()).toBe(
      true,
    )
    expect(render({}).find('.dt-button__deco').exists()).toBe(false)
    expect(render({ hover: 'sweep' }).find('.dt-button__sweep').exists()).toBe(
      true,
    )
  })

  /** 验证外观配置落为按钮自身的 CSS 变量。 */
  it('外观旋钮落成按钮自己的 CSS 变量，不改全局', () => {
    const style = renderDefaults({ fontSize: 24 })
      .get('button')
      .attributes('style')

    expect(style).toContain('--btn-font-size: 24px')
    expect(style).toContain('--btn-accent: var(--accent-primary)')
  })
})

/** 按钮点击交互事件上抛契约。 */
describe('按钮的上抛', () => {
  /** 验证未配置联动值时上抛不含 value 字段的点击事件。 */
  it('没配联动值时抛一个不带值的点击——显隐与弹窗要的就是这个形状', async () => {
    const wrapper = render({})
    await wrapper.get('button').trigger('click')

    expect(interactions(wrapper)).toEqual([[{ event: 'click' }]])
  })

  /** 验证配置联动值时上抛携带该值的点击事件。 */
  it('配了联动值就带上它，按值分流的动作靠它挑路', async () => {
    const wrapper = render({ linkValue: 'line-1' })
    await wrapper.get('button').trigger('click')

    expect(interactions(wrapper)).toEqual([
      [{ event: 'click', value: 'line-1' }],
    ])
  })

  /** 验证禁用状态下设置 disabled 属性且不上抛点击事件。 */
  it('禁用时一次都不上抛：disabled 属性挡真人，这一道挡程序派发的事件', async () => {
    const wrapper = render({ disabled: true, linkValue: 'line-1' })
    await wrapper.get('button').trigger('click')

    expect(interactions(wrapper)).toEqual([])
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  })

  /** 验证更新联动值后点击上抛最新配置值。 */
  it('改了联动值之后抛的是新值，不是挂载那一刻的值', async () => {
    const wrapper = render({ linkValue: '旧' })
    await wrapper.setProps({ config: { linkValue: '新' } })
    await wrapper.get('button').trigger('click')

    expect(interactions(wrapper)).toEqual([[{ event: 'click', value: '新' }]])
  })
})

/** 按钮可访问性标签与提示契约。 */
describe('按钮的可访问性', () => {
  /** 验证存在可见文案时不设置 aria-label。 */
  it('有文案时不写 aria-label：它会盖掉屏幕上写的字', () => {
    expect(
      render({ text: '进入详情' }).get('button').attributes('aria-label'),
    ).toBeUndefined()
  })

  /** 验证纯图标按钮使用悬停提示作为 aria-label 与 title。 */
  it('只摆图标时读屏拿到的是悬停提示', () => {
    const button = render({ text: '', icon: 'home', hint: '返回总览' }).get(
      'button',
    )

    expect(button.attributes('aria-label')).toBe('返回总览')
    expect(button.attributes('title')).toBe('返回总览')
  })

  /** 验证未配置悬停提示时不挂载 title 属性。 */
  it('没填提示就不挂 title，免得悬停弹出一个空气泡', () => {
    expect(render({}).get('button').attributes('title')).toBeUndefined()
  })
})
