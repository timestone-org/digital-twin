/**
 * @fileoverview 验证视点切换清单过滤、主动切换、键盘快捷键与监听作用域契约。
 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, type PropType } from 'vue'

import {
  useViewpointSwitch,
  type ViewpointSwitch,
} from '../src/useViewpointSwitch'

/**
 * 构造包含三个默认相机的归一化孪生配置。
 * @param viewpoints 覆盖默认视点切换设置的配置项
 */
function config(viewpoints: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    model: { asset: 'asset:0192f0aa-0000-7000-8000-000000000001' },
    cameras: [
      { id: 'c1', name: '总览', position: [1, 0, 0], target: [0, 0, 0] },
      { id: 'c2', name: '侧面', position: [0, 1, 0], target: [0, 0, 0] },
      { id: 'c3', name: '顶视', position: [0, 0, 1], target: [0, 0, 0] },
    ],
    viewpoints: { enabled: true, keyboard: true, ...viewpoints },
  })
}

/**
 * 在测试宿主组件中挂载视点切换控制器并绑定监听。
 * @param viewpoints 覆盖默认视点切换设置的配置项
 */
function setup(viewpoints: Record<string, unknown> = {}) {
  const switched: string[] = []
  const settings = config(viewpoints)
  const held: { api: ViewpointSwitch | null } = { api: null }

  const Host = defineComponent({
    props: {
      config: { type: Object as PropType<TwinConfig>, required: true },
    },
    /**
     * 装配视点切换控制器并渲染挂载元素。
     * @param props 组件属性
     */
    setup(props) {
      const element = { current: null as HTMLElement | null }
      held.api = useViewpointSwitch({
        element: () => element.current,
        config: () => props.config,
        onSwitch: (camera) => switched.push(camera.id),
      })
      return () =>
        h('div', { ref: (el) => (element.current = el as HTMLElement) })
    },
  })

  const wrapper = mount(Host, {
    props: { config: settings },
    attachTo: document.body,
  })
  const api = held.api
  if (api === null) throw new Error('组合式函数还没挂起来')
  api.attach()
  return {
    api,
    element: wrapper.element as HTMLElement,
    switched,
    wrapper,
  }
}

/**
 * 在指定宿主元素上派发可取消的键盘按下事件。
 * @param element 接收按键事件的目标元素
 * @param key 按键名称
 */
function press(element: HTMLElement, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, cancelable: true })
  element.dispatchEvent(event)
  return event
}

/** 验证视点展示清单的开关控制、排序与无效引用过滤。 */
describe('要显示哪几个', () => {
  /** 验证关闭视点开关时不显示任何视点项。 */
  it('开关关着时一个都不显示', () => {
    const { api } = setup({ enabled: false })

    expect(api.items.value).toHaveLength(0)
  })

  /** 验证未指定 items 时按配置顺序展示全部视点。 */
  it('没列 items 时按视点的文档序全显示', () => {
    const { api } = setup()

    expect(api.items.value.map((item) => item.id)).toEqual(['c1', 'c2', 'c3'])
  })

  /** 验证指定 items 时严格按其顺序与子集展示视点。 */
  it('列了 items 就按它的顺序，且只显示列到的', () => {
    const { api } = setup({ items: ['c3', 'c1'] })

    expect(api.items.value.map((item) => item.id)).toEqual(['c3', 'c1'])
  })

  /** 验证指向不存在视点的悬空标识会被跳过。 */
  it('指向已删视点的 id 直接跳过，不占位', () => {
    const { api } = setup({ items: ['c1', 'ghost', 'c2'] })

    expect(api.items.value.map((item) => item.id)).toEqual(['c1', 'c2'])
  })
})

/** 验证主动切换视点的回调与当前选中态更新。 */
describe('切换', () => {
  /** 验证切换有效视点会触发回调并更新当前激活标识。 */
  it('点一个视点把它交给宿主，并记成当前', () => {
    const { api, switched } = setup()

    api.switchTo('c2')

    expect(switched).toEqual(['c2'])
    expect(api.activeId.value).toBe('c2')
  })

  /** 验证切换不在清单内的视点标识不会触发回调或修改选中态。 */
  it('切一个不在清单里的 id 什么都不做', () => {
    const { api, switched } = setup({ items: ['c1'] })

    api.switchTo('c3')

    expect(switched).toEqual([])
    expect(api.activeId.value).toBe('')
  })
})

/** 验证数字键、方括号键、输入保护与监听注销行为。 */
describe('键盘', () => {
  /** 验证数字键可切换到清单对应位置的视点。 */
  it('数字键切到对应那一个', () => {
    const { element, switched } = setup()

    press(element, '2')

    expect(switched).toEqual(['c2'])
  })

  /** 验证数字键超出清单长度时不触发切换且不阻止默认行为。 */
  it('数字超出清单长度时不动，也不拦掉这次按键', () => {
    const { element, switched } = setup({ items: ['c1'] })

    const event = press(element, '5')

    expect(switched).toEqual([])
    expect(event.defaultPrevented).toBe(false)
  })

  /** 验证右方括号键向后循环切换视点清单。 */
  it('方括号在清单里前后翻，且首尾相接', () => {
    const { api, element, switched } = setup()
    api.switchTo('c1')

    press(element, ']')
    press(element, ']')
    press(element, ']')

    expect(switched).toEqual(['c1', 'c2', 'c3', 'c1'])
  })

  /** 验证左方括号键向前切换视点清单。 */
  it('左方括号往回翻', () => {
    const { api, element, switched } = setup()
    api.switchTo('c2')

    press(element, '[')

    expect(switched.at(-1)).toBe('c1')
  })

  /** 验证未选中过视点时按右方括号从首项往后切换。 */
  it('还没切过时从第一个开始翻', () => {
    const { element, switched } = setup()

    press(element, ']')

    expect(switched).toEqual(['c2'])
  })

  /** 验证关闭键盘选项后数字键不触发视点切换。 */
  it('keyboard 关着时数字键不响应', () => {
    const { element, switched } = setup({ keyboard: false })

    press(element, '1')

    expect(switched).toEqual([])
  })

  /** 验证焦点位于输入框内时不响应视点快捷键。 */
  it('焦点在输入框里时不抢键', () => {
    const { element, switched } = setup()
    const input = document.createElement('input')
    element.append(input)

    const event = new KeyboardEvent('keydown', { key: '1', cancelable: true })
    input.dispatchEvent(event)

    expect(switched).toEqual([])
  })

  /** 验证调用 detach 后键盘监听不再响应。 */
  it('摘掉监听之后不再响应', () => {
    const { api, element, switched } = setup()

    api.detach()
    press(element, '1')

    expect(switched).toEqual([])
  })

  /** 验证宿主组件卸载后自动解除键盘监听。 */
  it('组件卸载后监听自己摘掉', () => {
    const { element, switched, wrapper } = setup()

    wrapper.unmount()
    press(element, '1')

    expect(switched).toEqual([])
  })
})

/** 验证视点清单为空时的键盘安全行为。 */
describe('清单为空时', () => {
  /** 验证清单为空时按键不抛错也不触发切换。 */
  it('键盘什么都不做，不炸', () => {
    const { element, switched } = setup({ enabled: false })

    expect(() => press(element, '1')).not.toThrow()
    expect(switched).toEqual([])
  })
})

/** 验证键盘监听仅绑定在宿主元素上的作用域契约。 */
describe('只挂在宿主上', () => {
  /** 验证初始化时不会向全局 window 注册 keydown 监听。 */
  it('不往 window 上挂监听', () => {
    const spy = vi.spyOn(window, 'addEventListener')

    setup()

    expect(spy).not.toHaveBeenCalledWith('keydown', expect.anything())
    spy.mockRestore()
  })
})
