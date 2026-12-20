/**
 * @fileoverview 验证 nav-tabs 组件的渲染、选中态优先级、本地切换以及联动事件上抛契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Component from '../../../src/modules/nav-tabs/Component.vue'
import manifest from '../../../src/modules/nav-tabs/manifest'
import { configDefaults } from '../../../src/shared/config'

// 三项默认页签测试数据
const THREE_TABS = [
  { label: '总览', emitValue: 'overview' },
  { label: '能耗', emitValue: 'energy' },
  { label: '设备', emitValue: 'device' },
]

/**
 * 挂载页签栏组件。
 * @param config 组件配置项
 * @param activeValue 可选的宿主传入当前选中联动值
 */
function render(config: Record<string, unknown> = {}, activeValue?: string) {
  return mount(Component, {
    props: {
      config,
      values: {},
      ...(activeValue === undefined ? {} : { meta: { activeValue } }),
    },
  })
}

/**
 * 使用清单默认配置合并覆盖项后挂载页签栏组件。
 * @param extra 需要覆盖的配置项
 */
function renderDefaults(extra: Record<string, unknown> = {}) {
  return render({ ...configDefaults(manifest.configSchema), ...extra })
}

/**
 * 获取组件触发的交互事件参数列表。
 * @param wrapper 组件挂载包装器
 */
function interactions(wrapper: ReturnType<typeof render>): unknown[] {
  return wrapper.emitted('interaction') ?? []
}

/**
 * 提取当前处于选中态的按钮文案列表。
 * @param wrapper 组件挂载包装器
 */
function activeLabels(wrapper: ReturnType<typeof render>): string[] {
  return wrapper
    .findAll('button')
    .filter((button) => button.attributes('aria-pressed') === 'true')
    .map((button) => button.text())
}

/** 验证页签栏按钮骨架、图标与 CSS 变量输出。 */
describe('页签栏的骨架', () => {
  /** 验证每个页签均渲染为原生 button 元素。 */
  it('一格一个原生 button：键盘、焦点与读屏角色都靠它', () => {
    const buttons = render({ items: THREE_TABS }).findAll('button')

    expect(buttons).toHaveLength(3)
    expect(buttons[0]?.attributes('type')).toBe('button')
  })

  /** 验证默认配置渲染三个页签按钮。 */
  it('出厂配置就是三格，拖进画布不是一条空轨道', () => {
    expect(renderDefaults().findAll('button')).toHaveLength(3)
  })

  /** 验证配置图标时按字号派生尺寸渲染图标节点。 */
  it('配了图标才画图标，尺寸跟着字号走', () => {
    const wrapper = render({
      items: [{ label: '总览', icon: 'gauge' }, { label: '能耗' }],
      fontSize: 20,
    })

    expect(wrapper.findAll('svg')).toHaveLength(1)
    expect(wrapper.get('svg').attributes('width')).toBe('22')
  })

  /** 验证外观配置落为组件根节点 CSS 变量。 */
  it('外观旋钮落成轨道自己的 CSS 变量，不改全局', () => {
    const style = renderDefaults({ fontSize: 22 })
      .get('.dt-tabs')
      .attributes('style')

    expect(style).toContain('--tab-font-size: 22px')
    expect(style).toContain('--tab-accent: var(--accent-primary)')
  })
})

/** 验证页签栏初始选中、点击切换与宿主同步优先级。 */
describe('页签栏的选中态', () => {
  /** 验证初始渲染高亮默认选中索引对应的页签。 */
  it('开屏高亮「默认选中」那一格', () => {
    expect(activeLabels(render({ items: THREE_TABS, activeIndex: 2 }))).toEqual(
      ['能耗'],
    )
  })

  /** 验证点击页签后仅目标页签处于高亮状态。 */
  it('点一格就把高亮挪过去，同时只有一格是选中的', async () => {
    const wrapper = render({ items: THREE_TABS })
    await wrapper.findAll('button')[2]?.trigger('click')

    expect(activeLabels(wrapper)).toEqual(['设备'])
  })

  /** 验证默认选中配置变更时更新当前高亮项。 */
  it('改了「默认选中」就回到配置那一档，不停在上次点过的格上', async () => {
    const wrapper = render({ items: THREE_TABS })
    await wrapper.findAll('button')[2]?.trigger('click')
    await wrapper.setProps({ config: { items: THREE_TABS, activeIndex: 2 } })

    expect(activeLabels(wrapper)).toEqual(['能耗'])
  })

  /** 验证宿主传入有效当前值时覆盖静态默认选中。 */
  it('宿主说当前在哪一格，就高亮哪一格，不看「默认选中」', () => {
    const wrapper = render({ items: THREE_TABS, activeIndex: 3 }, 'energy')

    expect(activeLabels(wrapper)).toEqual(['能耗'])
  })

  /** 验证宿主传入未知值时回落到默认选中索引。 */
  it('宿主给的值不在任何一格上时回落「默认选中」', () => {
    const wrapper = render({ items: THREE_TABS, activeIndex: 3 }, '不认识')

    expect(activeLabels(wrapper)).toEqual(['设备'])
  })

  /** 验证允许本地选择时用户点击优先生效。 */
  it('宿主允许本地选择时，刚点过的那一格赢过宿主推的那一格', async () => {
    const wrapper = render({ items: THREE_TABS }, 'overview')
    await wrapper.findAll('button')[1]?.trigger('click')

    expect(activeLabels(wrapper)).toEqual(['能耗'])
  })

  /** 验证宿主锁定等待期间保持当前选中格并在解除后恢复本地切换。 */
  it('宿主等待文档时保持已展示的选中格，解除等待后恢复本地选择', async () => {
    const wrapper = render({ items: THREE_TABS }, 'overview')
    await wrapper.setProps({
      meta: { activeValue: 'overview', holdActiveValue: true },
    })
    await wrapper.findAll('button')[1]?.trigger('click')
    expect(activeLabels(wrapper)).toEqual(['总览'])
    expect(interactions(wrapper)).toEqual([
      [{ event: 'select', value: 'energy' }],
    ])

    await wrapper.setProps({ meta: { activeValue: 'overview' } })
    await wrapper.findAll('button')[1]?.trigger('click')
    expect(activeLabels(wrapper)).toEqual(['能耗'])
  })

  /** 验证宿主切换页面值时同步更新高亮页签。 */
  it('宿主换了一张屏就回到它推的那一格，不停在上次点过的格上', async () => {
    const wrapper = render({ items: THREE_TABS }, 'overview')
    await wrapper.findAll('button')[1]?.trigger('click')
    await wrapper.setProps({ meta: { activeValue: 'device' } })

    expect(activeLabels(wrapper)).toEqual(['设备'])
  })

  /** 验证页签数量减少后越界高亮回落到配置默认项。 */
  it('点过之后把格删到更少时高亮回落配置档，不会落在空处', async () => {
    const wrapper = render({ items: THREE_TABS })
    await wrapper.findAll('button')[2]?.trigger('click')
    await wrapper.setProps({ config: { items: THREE_TABS.slice(0, 2) } })

    expect(activeLabels(wrapper)).toEqual(['总览'])
  })
})

/** 验证页签栏点击交互事件的上抛规则。 */
describe('页签栏的上抛', () => {
  /** 验证点击配置联动值的页签上抛 select 事件及对应值。 */
  it('点一格上抛「选项点击」并带上这一格的联动值', async () => {
    const wrapper = render({ items: THREE_TABS })
    await wrapper.findAll('button')[1]?.trigger('click')

    expect(interactions(wrapper)).toEqual([
      [{ event: 'select', value: 'energy' }],
    ])
  })

  /** 验证点击未配置联动值的页签仅切换高亮不上抛事件。 */
  it('没配联动值的格只挪高亮不上抛：没有值的事件命不中任何一条按值分派的规则', async () => {
    const wrapper = render({ items: [{ label: '总览' }, { label: '能耗' }] })
    await wrapper.findAll('button')[1]?.trigger('click')

    expect(interactions(wrapper)).toEqual([])
    expect(activeLabels(wrapper)).toEqual(['能耗'])
  })

  /** 验证禁用页签既不切换高亮也不上抛事件。 */
  it('禁用格既不上抛也不挪高亮，disabled 属性挡真人、这一道挡程序派发的事件', async () => {
    const wrapper = render({
      items: [
        { label: '总览', emitValue: 'overview' },
        { label: '能耗', emitValue: 'energy', disabled: true },
      ],
    })
    await wrapper.findAll('button')[1]?.trigger('click')

    expect(interactions(wrapper)).toEqual([])
    expect(activeLabels(wrapper)).toEqual(['总览'])
    expect(wrapper.findAll('button')[1]?.attributes('disabled')).toBeDefined()
  })

  /** 验证联动值更新后点击上抛最新值。 */
  it('改了联动值之后抛的是新值，不是挂载那一刻的值', async () => {
    const wrapper = render({ items: [{ label: '总览', emitValue: '旧' }] })
    await wrapper.setProps({
      config: { items: [{ label: '总览', emitValue: '新' }] },
    })
    await wrapper.get('button').trigger('click')

    expect(interactions(wrapper)).toEqual([[{ event: 'select', value: '新' }]])
  })
})
