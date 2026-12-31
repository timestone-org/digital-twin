/**
 * @fileoverview 校验模块库基于注册清单的分组展示、搜索过滤、图标回落、废弃过滤与拖拽载荷行为。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ModuleManifest } from '@dt/contracts'
import { DtIcon } from '@dt/ui'

import { MODULE_DRAG_MIME } from '@/features/dashboard/moduleLibrary'
import ModuleLibrary from '@/pages/DashboardEditor/components/ModuleLibrary.vue'

/**
 * 构造测试用模块清单。
 *
 * @param over 覆盖默认清单字段的对象
 */
function manifest(over: Partial<ModuleManifest> = {}): ModuleManifest {
  return {
    type: 'demo',
    displayName: '演示',
    category: '演示',
    defaultSize: { width: 10, height: 10 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: {} }),
    ...over,
  }
}

// 测试用模块清单列表
const MANIFESTS = [
  manifest({
    type: 'a',
    displayName: '折线卡片',
    category: '图表',
    icon: 'activity',
  }),
  manifest({
    type: 'b',
    displayName: '页头',
    category: '布局',
    keywords: ['yetou'],
  }),
]

/** 模块库列表展示与点击事件行为。 */
describe('列出模块', () => {
  /** 验证按分类分组展示清单中的组名与模块名称。 */
  it('按 category 分组，组名与模块名都来自清单', () => {
    const wrapper = mount(ModuleLibrary, { props: { manifests: MANIFESTS } })

    expect(wrapper.text()).toContain('图表')
    expect(wrapper.text()).toContain('折线卡片')
    expect(wrapper.findAll('.dt-lib__item')).toHaveLength(2)
  })

  /** 验证点击模块卡片时发出完整模块清单对象。 */
  it('点一项抛出整份清单，而不是它的类型字符串', async () => {
    const wrapper = mount(ModuleLibrary, { props: { manifests: MANIFESTS } })

    await wrapper.find('[data-test="module-a"]').trigger('click')

    expect(wrapper.emitted('add')?.[0]?.[0]).toMatchObject({
      type: 'a',
      displayName: '折线卡片',
    })
  })

  /** 验证无可用模块时显示空态提示。 */
  it('一个模块都没注册时给一句能看的空态', () => {
    const wrapper = mount(ModuleLibrary, { props: { manifests: [] } })

    expect(wrapper.text()).toContain('没有匹配的模块')
  })
})

/** 模块库卡片栅格与信息展示行为。 */
describe('卡片栅格', () => {
  /** 验证每个分类对应一个栅格容器且包含该分类全部模块。 */
  it('一组模块只有一个栅格容器，列数交给 CSS 按栏宽算', () => {
    const wrapper = mount(ModuleLibrary, {
      props: {
        manifests: [
          ...MANIFESTS,
          manifest({ type: 'c', displayName: '页脚', category: '布局' }),
        ],
      },
    })

    const grids = wrapper.findAll('.dt-lib__grid')

    expect(grids.map((grid) => grid.findAll('.dt-lib__item').length)).toEqual([
      2, 1,
    ])
  })

  /** 验证卡片展示图标与名称，缺省图标回落至通用图标。 */
  it('每张卡片都有图标与名字，缺 icon 声明时回落到通用图标', () => {
    const wrapper = mount(ModuleLibrary, { props: { manifests: MANIFESTS } })
    const declared = wrapper.find('[data-test="module-a"]')
    const fallback = wrapper.find('[data-test="module-b"]')

    expect(declared.findComponent(DtIcon).props('name')).toBe('activity')
    expect(declared.find('.dt-lib__name').text()).toBe('折线卡片')
    expect(fallback.findComponent(DtIcon).props('name')).toBe('layout-grid')
  })

  /** 验证组标题旁显示该分类下的模块数量。 */
  it('组名旁标出这一组有几个模块', () => {
    const wrapper = mount(ModuleLibrary, { props: { manifests: MANIFESTS } })

    expect(wrapper.findAll('.dt-lib__count').map((el) => el.text())).toEqual([
      '1',
      '1',
    ])
  })
})

/** 模块库关键词搜索过滤行为。 */
describe('搜索', () => {
  /** 验证支持通过清单声明的别名关键词检索模块。 */
  it('按别名也搜得到', async () => {
    const wrapper = mount(ModuleLibrary, { props: { manifests: MANIFESTS } })

    await wrapper.find('.dt-input__el').setValue('yetou')

    expect(wrapper.findAll('.dt-lib__item')).toHaveLength(1)
    expect(wrapper.text()).toContain('页头')
  })

  /** 验证搜索无匹配结果时显示空态提示。 */
  it('一个都不命中时给空态而不是空白', async () => {
    const wrapper = mount(ModuleLibrary, { props: { manifests: MANIFESTS } })

    await wrapper.find('.dt-input__el').setValue('不存在')

    expect(wrapper.text()).toContain('没有匹配的模块')
  })
})

/** 已取代模块过滤行为。 */
describe('被取代的模块', () => {
  /** 验证声明被取代标记的模块不会出现在模块库列表中。 */
  it('声明了 replacedBy 的模块不进库，但别的照列', () => {
    const wrapper = mount(ModuleLibrary, {
      props: {
        manifests: [
          ...MANIFESTS,
          manifest({ type: 'old', displayName: '旧页头', replacedBy: 'b' }),
        ],
      },
    })

    expect(wrapper.text()).not.toContain('旧页头')
    expect(wrapper.findAll('.dt-lib__item')).toHaveLength(MANIFESTS.length)
  })
})

/** 模块库拖拽至画布的载荷行为。 */
describe('拖到画布', () => {
  /** 验证模块卡片可拖拽并写入自定义类型载荷。 */
  it('每一项都可拖，载荷是模块类型且走自定义 MIME', () => {
    const wrapper = mount(ModuleLibrary, { props: { manifests: MANIFESTS } })
    const item = wrapper.find('[data-test="module-a"]')
    const written: Record<string, string> = {}
    const transfer = {
      setData: (mime: string, value: string) => {
        written[mime] = value
      },
      effectAllowed: '',
    }
    const event = new Event('dragstart', { bubbles: true })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })

    expect(item.attributes('draggable')).toBe('true')
    item.element.dispatchEvent(event)

    expect(written[MODULE_DRAG_MIME]).toBe('a')
    expect(transfer.effectAllowed).toBe('copy')
  })
})
