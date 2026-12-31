/**
 * @fileoverview 助手图标组件测试：验证尺寸与表情样式、读屏语义、多实例资源隔离、图形命名空间与主题配色。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'

import AiCoreIcon from '@/components/ai/AiCoreIcon.vue'
import { AI_MOODS } from '@/features/ai/aiMood'

/** 验证 AiCoreIcon 的尺寸、状态、隔离与配色契约。 */
describe('AiCoreIcon', () => {
  /** 验证图标尺寸属性及小尺寸简化样式切换。 */
  it('按 size 出方形，并在小尺寸时启用光学简化类', () => {
    const regular = mount(AiCoreIcon, { props: { size: 52 } }).find('svg')
    expect(regular.attributes('width')).toBe('52')
    expect(regular.attributes('height')).toBe('52')
    expect(regular.classes()).not.toContain('ai-core--sm')

    const small = mount(AiCoreIcon, { props: { size: 24 } }).find('svg')
    expect(small.classes()).toContain('ai-core--sm')
  })

  /** 验证各表情状态挂载对应样式类名。 */
  it.each(AI_MOODS)('按 mood=%s 挂载对应状态类名', (mood) => {
    const svg = mount(AiCoreIcon, { props: { mood } }).find('svg')
    expect(svg.classes()).toContain(`ai-core--${mood}`)
  })

  /** 验证图标默认对辅助技术隐藏。 */
  it('对读屏是装饰件，标签由宿主自己给', () => {
    const svg = mount(AiCoreIcon).find('svg')
    expect(svg.attributes('aria-hidden')).toBe('true')
  })

  /** 验证同屏多份图标实例的内部标识互不冲突。 */
  it('同一个应用里挂两份，defs id 互不相同', () => {
    const pair = defineComponent({
      render: () => h('div', [h(AiCoreIcon), h(AiCoreIcon)]),
    })
    const ids = mount(pair)
      .findAll('[id]')
      .map((node) => node.attributes('id'))
    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)
  })

  /** 验证图标子元素处于 SVG 命名空间内。 */
  it('子件的元素挂在 SVG 命名空间里，而不是 HTML', () => {
    const g = mount(AiCoreIcon).find('g.bot')
    expect(g.exists()).toBe(true)
    expect(g.element.namespaceURI).toBe('http://www.w3.org/2000/svg')
  })

  /** 验证所有绘制颜色均来自主题变量、实例定义或透明值。 */
  it.each(['fill', 'stroke', 'stop-color', 'flood-color'])(
    '%s 使用主题派生令牌、实例定义或透明填充',
    (attribute) => {
      const paints = mount(AiCoreIcon)
        .findAll(`[${attribute}]`)
        .map((element) => element.attributes(attribute))
      expect(paints.length).toBeGreaterThan(0)
      for (const paint of paints) {
        expect(paint).toMatch(/^(?:none|url\(#[^)]+\)|var\(--ai-[a-z-]+\))$/)
      }
    },
  )

  /** 验证图标内的引用均指向当前实例自身的定义节点。 */
  it('url(#…) 引用全部指向自己实例的 defs', () => {
    const wrapper = mount(AiCoreIcon)
    const ids = wrapper.findAll('[id]').map((node) => node.attributes('id'))
    const marker = 'url(#'
    const refs = wrapper
      .findAll('[fill], [stroke], [filter], [clip-path]')
      .flatMap((node) =>
        ['fill', 'stroke', 'filter', 'clip-path'].map((key) =>
          node.attributes(key),
        ),
      )
      .filter((value): value is string => value?.startsWith(marker) === true)
      .map((value) => value.slice(marker.length, -1))
    expect(refs.length).toBeGreaterThan(0)
    for (const target of refs) expect(ids).toContain(target)
  })
})
