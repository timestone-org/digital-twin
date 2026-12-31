/**
 * @fileoverview 联动运行时节点显隐响应式更新与可点击宿主键盘事件隔离测试。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, provide, type SetupContext } from 'vue'
import type { InteractionRule, ModuleManifest } from '@dt/contracts'

import ModuleRenderer from '../src/ModuleRenderer.vue'
import {
  INTERACTION_KEY,
  createInteractionRuntime,
} from '../src/interactionRuntime'

/** 验证联动运行时节点初始显隐更新的响应式行为。 */
describe('interactionRuntime nodes 响应式', () => {
  /** 验证重新初始化节点显隐后可见性计算属性自动更新。 */
  it('init 更新节点初始显隐后 computed(isVisible) 自动重算', () => {
    const runtime = createInteractionRuntime()
    const visible = computed(() => runtime.isVisible('panel-a'))

    runtime.init([], [{ nodeId: 'panel-a', isVisible: true }])
    expect(visible.value).toBe(true)

    runtime.init([], [{ nodeId: 'panel-a', isVisible: false }])
    expect(visible.value).toBe(false)

    runtime.init([], [{ nodeId: 'panel-a', isVisible: true }])
    expect(visible.value).toBe(true)
  })
})

/** 验证可点击宿主的键盘事件与内部子控件的隔离行为。 */
describe('ModuleRenderer hostClickable 键盘事件隔离', () => {
  /** 验证子控件上的 Enter 与 Space 按键不触发宿主点击联动。 */
  it('子控件上的 Enter / Space 不被宿主拦截也不误触发宿主 click 联动', async () => {
    const ChildButton = defineComponent({
      /** 渲染用于验证按键隔离的内部按钮控件。 */
      setup() {
        return () =>
          h('button', { class: 'inner-control', type: 'button' }, '动作')
      },
    })
    const manifest: ModuleManifest = {
      type: 'child-btn-probe',
      displayName: '子控件探针',
      category: '测试',
      defaultSize: { width: 100, height: 100 },
      configSchema: [],
      bindings: [],
      hostClickable: true,
      component: () => Promise.resolve({ default: ChildButton }),
    }
    const rules: InteractionRule[] = [
      {
        id: 'r1',
        source: { nodeId: 'host-1', event: 'click' },
        action: { type: 'toggle', targets: ['target-1'] },
      },
    ]
    const runtime = createInteractionRuntime()
    runtime.init(rules, [
      { nodeId: 'host-1', isVisible: true },
      { nodeId: 'target-1', isVisible: true },
    ])

    const wrapper = mount(
      {
        /**
         * 向插槽子树提供联动运行时上下文。
         * @param _props 组件属性
         */
        setup(_props: Record<string, never>, { slots }: SetupContext) {
          provide(INTERACTION_KEY, runtime)
          return () => slots.default?.()
        },
      },
      {
        slots: {
          default: () =>
            h(ModuleRenderer, {
              moduleType: 'child-btn-probe',
              nodeId: 'host-1',
              getManifest: () => manifest,
            }),
        },
      },
    )
    await flushPromises()
    await vi.waitFor(() => {
      expect(wrapper.find('.inner-control').exists()).toBe(true)
    })

    const innerButton = wrapper.get('.inner-control').element
    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    innerButton.dispatchEvent(enterEvent)
    expect(enterEvent.defaultPrevented).toBe(false)
    expect(runtime.isVisible('target-1')).toBe(true)

    const spaceEvent = new KeyboardEvent('keydown', {
      key: ' ',
      bubbles: true,
      cancelable: true,
    })
    innerButton.dispatchEvent(spaceEvent)
    expect(spaceEvent.defaultPrevented).toBe(false)
    expect(runtime.isVisible('target-1')).toBe(true)

    await wrapper.get('.dt-module').trigger('keydown', { key: 'Enter' })
    expect(runtime.isVisible('target-1')).toBe(false)

    wrapper.unmount()
  })
})
