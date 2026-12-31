/**
 * @fileoverview 验证信息卡片单格组件的分段结构、状态样式、图标模式、样式变量与点击冒泡契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import InfoCell from '../../../src/modules/info-card/InfoCell.vue'
import type { CardCell } from '../../../src/modules/info-card/cells'
import {
  readCardLook,
  type CardLook,
} from '../../../src/modules/info-card/look'

/**
 * 构造可覆写字段的指标格测试数据。
 * @param over 需要覆写的指标格属性
 */
function cell(over: Partial<CardCell> = {}): CardCell {
  return {
    key: 'cell-a',
    index: 0,
    label: '今日产热量',
    labelIsHit: false,
    emoji: '',
    icon: '',
    state: 'ok',
    text: '12,386',
    unit: 'kWh',
    reason: '',
    digit: true,
    percentRail: null,
    gradient: false,
    blink: false,
    dot: null,
    compare: null,
    emitValue: '',
    vars: {},
    ...over,
  }
}

/**
 * 读取指定配置计算得到的卡片外观对象。
 * @param config 信息卡片外观配置
 */
function look(config: Record<string, unknown> = {}): CardLook {
  return readCardLook(config)
}

/**
 * 挂载单个信息卡片指标格组件。
 * @param over 需要覆写的指标格属性
 * @param config 信息卡片外观配置
 */
function render(
  over: Partial<CardCell> = {},
  config: Record<string, unknown> = {},
): ReturnType<typeof mount> {
  return mount(InfoCell, { props: { cell: cell(over), look: look(config) } })
}

/** 校验指标格各内容分段的按需渲染与语义属性。 */
describe('段序固定的四段', () => {
  /** 确认标签、读数与单位分别渲染到对应节点。 */
  it('标签、读数与单位各出一件', () => {
    const wrapper = render()

    expect(wrapper.get('.ic-label').text()).toBe('今日产热量')
    expect(wrapper.get('.ic-value').text()).toBe('12,386')
    expect(wrapper.get('.ic-unit').text()).toBe('kWh')
  })

  /** 确认标签为空时不渲染标签节点且不附加标签位置修饰类。 */
  it('没有标签时整行不渲染，档位类名也不挂', () => {
    const wrapper = render({ label: '' }, { labelPlace: 'left' })

    expect(wrapper.find('.ic-label').exists()).toBe(false)
    expect(wrapper.get('.ic-cell').classes()).not.toContain(
      'ic-cell--label-left',
    )
  })

  /** 确认存在标签时按配置附加对应的位置修饰类。 */
  it('有标签时才挂档位类名，三档各一个', () => {
    for (const place of ['above', 'below', 'left']) {
      const wrapper = render({}, { labelPlace: place })

      expect(wrapper.get('.ic-cell').classes()).toContain(
        `ic-cell--label-${place}`,
      )
    }
  })

  /** 确认命中规则文案替换标签时附加高亮类。 */
  it('命中文案顶掉标签时换一个类，颜色跟着数值色走', () => {
    const wrapper = render({ label: '超限', labelIsHit: true })

    expect(wrapper.get('.ic-label').classes()).toContain('ic-label--hit')
    expect(render().get('.ic-label').classes()).not.toContain('ic-label--hit')
  })

  /** 确认单位为空时不渲染单位节点。 */
  it('单位为空时整件不出——一个空的 i 会白占一道间隙', () => {
    expect(render({ unit: '' }).find('.ic-unit').exists()).toBe(false)
  })

  /** 确认涨跌对比块正确渲染箭头、差值与说明文本。 */
  it('涨跌块三件按有没有内容各自出', () => {
    const wrapper = render({
      compare: { dir: 'up', arrow: '▲', text: '20%', label: '较上期' },
    })

    expect(wrapper.get('.ic-compare__arrow').text()).toBe('▲')
    expect(wrapper.get('.ic-compare__delta').text()).toBe('20%')
    expect(wrapper.get('.ic-compare__label').text()).toBe('较上期')
  })

  /** 确认缺少注脚或对比数据时省略对应节点。 */
  it('没有注脚就不画注脚，没有涨跌块就整块不画', () => {
    const bare = render({
      compare: { dir: 'flat', arrow: '—', text: '0', label: '' },
    })

    expect(bare.find('.ic-compare__label').exists()).toBe(false)
    expect(render().find('.ic-compare').exists()).toBe(false)
  })

  /** 确认状态点将严重度文案暴露给读屏标签与悬停提示。 */
  it('状态点自己没有文字，靠严重度那个词给读屏与悬停提示', () => {
    const wrapper = render({ dot: { level: 'danger', text: '危急' } })
    const dot = wrapper.get('.ic-dot')

    expect(dot.attributes('aria-label')).toBe('危急')
    expect(dot.attributes('title')).toBe('危急')
    expect(render().find('.ic-dot').exists()).toBe(false)
  })
})

/** 校验四种读数状态与视觉强调类的映射关系。 */
describe('读数四档', () => {
  /** 确认三种非正常读数状态分别附加对应修饰类。 */
  it('三档没有读数的各挂一个类——屏上全靠它们给的颜色与透明度分开', () => {
    /**
     * 挂载指定状态的指标格并返回读数节点的类名列表。
     * @param state 指标格取数状态
     */
    const classOf = (state: CardCell['state']): string[] =>
      render({ state, text: '—', unit: '' }).get('.ic-value').classes()

    expect(classOf('pending')).toContain('ic-value--pending')
    expect(classOf('unbound')).toContain('ic-value--unbound')
    expect(classOf('error')).toContain('ic-value--error')
  })

  /** 确认正常读数状态不附加状态修饰类。 */
  it('有值那一档不挂任何档位类', () => {
    const classes = render().get('.ic-value').classes()

    expect(classes).toEqual(['ic-value'])
  })

  /** 确认失败原因仅在无值状态挂载至 title 属性。 */
  it('没有值的那一句话挂 title，有值时不挂', () => {
    const absent = render({ state: 'error', reason: '取不到：点位不存在' })

    expect(absent.get('.ic-value').attributes('title')).toBe(
      '取不到：点位不存在',
    )
    expect(render().get('.ic-value').attributes('title')).toBeUndefined()
  })

  /** 确认渐变、普通字体与闪烁修饰类相互独立生效。 */
  it('渐变、回退正文字体与闪烁三个类各自独立', () => {
    const wrapper = render({ gradient: true, digit: false, blink: true })
    const classes = wrapper.get('.ic-value').classes()

    expect(classes).toContain('ic-value--gradient')
    expect(classes).toContain('ic-value--plain')
    expect(classes).toContain('ic-value--blink')
  })
})

/** 校验角标与图标容器两种图标模式的优先级和空态隐藏。 */
describe('两种图标画法', () => {
  /** 确认角标模式下优先渲染图片素材。 */
  it('右上角标画素材图', () => {
    const wrapper = render({ icon: '/i.png' }, { icon: { mode: 'corner' } })

    expect(wrapper.get('img.ic-corner').attributes('src')).toBe('/i.png')
  })

  /** 确认角标模式缺少图片时回退显示表情符号。 */
  it('取不到素材图时角标退回 emoji', () => {
    const wrapper = render({ emoji: '🌡️' }, { icon: { mode: 'corner' } })

    expect(wrapper.get('.ic-corner--emoji').text()).toBe('🌡️')
  })

  /** 确认角标模式无素材且无表情时不渲染角标节点。 */
  it('两者都空时角标整件不画，不留一个碎图', () => {
    const wrapper = render({}, { icon: { mode: 'corner' } })

    expect(wrapper.find('.ic-corner').exists()).toBe(false)
  })

  /** 确认图标容器模式中图片优先于表情符号。 */
  it('图标容器里素材图优先，其次 emoji', () => {
    const image = render(
      { icon: '/i.png', emoji: '🌡️' },
      { icon: { mode: 'badge' } },
    )
    const emoji = render({ emoji: '🌡️' }, { icon: { mode: 'badge' } })

    expect(image.get('.ic-badge__img').attributes('src')).toBe('/i.png')
    expect(emoji.get('.ic-badge').text()).toBe('🌡️')
    expect(emoji.find('.ic-badge__img').exists()).toBe(false)
  })

  /** 确认图标容器模式无内容时不渲染容器元素。 */
  it('两者都空时整个容器不画——留下来就是一个空圈', () => {
    expect(
      render({}, { icon: { mode: 'badge' } })
        .find('.ic-badge')
        .exists(),
    ).toBe(false)
  })

  /** 确认关闭图标模式时不渲染任何图标节点。 */
  it('不画那一档两种画法都不出，即使这一格有图', () => {
    const wrapper = render(
      { icon: '/i.png', emoji: '🌡️' },
      { icon: { mode: 'none' } },
    )

    expect(wrapper.find('.ic-corner').exists()).toBe(false)
    expect(wrapper.find('.ic-badge').exists()).toBe(false)
  })
})

/** 校验指标格级外观修饰类、变量注入与交互手型类。 */
describe('档位类与变量', () => {
  /** 确认卡片级外壳与悬停档位类直接附加在指标格节点上。 */
  it('块级档位类一份挂在格上，样式表因此不必写后代选择器', () => {
    const classes = render({}, { cellShell: 'accent', hover: 'lift' })
      .get('.ic-cell')
      .classes()

    expect(classes).toContain('ic--shell-accent')
    expect(classes).toContain('ic--hover-lift')
  })

  /** 确认块级与格级样式变量合并输出在指标格内联样式中。 */
  it('块级变量与逐格变量一起摊在格上：一格能脱开容器单独挂载', () => {
    const wrapper = render(
      { vars: { '--ic-cell-color': 'var(--state-danger)' } },
      { valueGlow: 12 },
    )
    const style = wrapper.get('.ic-cell').attributes('style') ?? ''

    expect(style).toContain('--ic-value-glow: 12px')
    expect(style).toContain('--ic-cell-color: var(--state-danger)')
  })

  /** 确认仅配置联动值的指标格附加可点击手型修饰类。 */
  it('配了联动值的格才是手型', () => {
    expect(render({ emitValue: 'a' }).get('.ic-cell').classes()).toContain(
      'ic-cell--pick',
    )
    expect(render().get('.ic-cell').classes()).not.toContain('ic-cell--pick')
  })
})

/** 校验点击指标格时的 pick 事件发射与冒泡控制。 */
describe('点一格', () => {
  /** 确认配置联动值时阻止冒泡并触发 pick，未配置时放行冒泡。 */
  it('配了联动值的格吞冒泡，没配的放它上去让整块兜底', async () => {
    const spy = vi.fn()
    document.body.addEventListener('click', spy)

    const picked = mount(InfoCell, {
      attachTo: document.body,
      props: { cell: cell({ emitValue: 'unit-a' }), look: look() },
    })
    await picked.get('.ic-cell').trigger('click')
    expect(spy).not.toHaveBeenCalled()
    expect(picked.emitted('pick')).toEqual([['unit-a']])
    picked.unmount()

    const plain = mount(InfoCell, {
      attachTo: document.body,
      props: { cell: cell({ emitValue: '' }), look: look() },
    })
    await plain.get('.ic-cell').trigger('click')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(plain.emitted('pick')).toBeUndefined()
    plain.unmount()

    document.body.removeEventListener('click', spy)
  })
})
