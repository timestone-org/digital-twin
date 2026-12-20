/**
 * @fileoverview 渲染宿主联动接线测试，覆盖可点击外观与事件转发契约。
 */
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import {
  defineComponent,
  h,
  provide,
  type PropType,
  type SetupContext,
} from 'vue'
import type { InteractionRule, ModuleManifest, ModuleMeta } from '@dt/contracts'

import ModuleRenderer from '../src/ModuleRenderer.vue'
import {
  INTERACTION_KEY,
  createInteractionRuntime,
} from '../src/interactionRuntime'

let lastMeta: ModuleMeta | undefined

const Probe = defineComponent({
  props: {
    config: { type: Object, required: false, default: undefined },
    values: { type: Object, required: false, default: undefined },
    meta: {
      type: Object as PropType<ModuleMeta>,
      required: false,
      default: undefined,
    },
  },
  emits: ['interaction'],
  /**
   * 渲染带点击上抛行为的探针子按钮。
   * @param props 组件属性
   */
  setup(props, { emit }) {
    return () => {
      lastMeta = props.meta
      return h(
        'button',
        {
          class: 'probe-btn',
          onClick: (event: MouseEvent) => {
            event.stopPropagation()
            emit('interaction', { event: 'click', value: 'row-1' })
          },
        },
        '子项',
      )
    }
  },
})

/**
 * 构造测试用模块清单。
 * @param over 需要覆盖的清单字段
 */
function manifestOf(over: Partial<ModuleManifest> = {}): ModuleManifest {
  return {
    type: 'probe',
    displayName: '探针',
    category: '测试',
    defaultSize: { width: 100, height: 100 },
    configSchema: [],
    bindings: [],
    emitsInteractions: true,
    component: () => Promise.resolve({ default: Probe }),
    ...over,
  }
}

/**
 * 构造点击触发的联动规则。
 * @param action 规则触发的动作配置
 */
function clickRule(action: InteractionRule['action']): InteractionRule {
  return { id: 'r', source: { nodeId: 'n1', event: 'click' }, action }
}

/**
 * 在可选联动运行环境中挂载模块渲染器。
 * @param manifest 待渲染模块清单
 * @param rules 联动规则列表；传 null 表示不提供联动环境
 */
async function mountWith(
  manifest: ModuleManifest,
  rules: InteractionRule[] | null,
) {
  const runtime = rules === null ? null : createInteractionRuntime()
  runtime?.init(rules ?? [], [
    { nodeId: 'n1', isVisible: true },
    { nodeId: 'target', isVisible: true },
  ])
  const wrapper = mount(
    {
      /**
       * 向插槽子树提供联动运行时上下文。
       * @param _props 组件属性
       */
      setup(_props: Record<string, never>, { slots }: SetupContext) {
        if (runtime !== null) provide(INTERACTION_KEY, runtime)
        return () => slots.default?.()
      },
    },
    {
      slots: {
        default: () =>
          h(ModuleRenderer, {
            moduleType: 'probe',
            nodeId: 'n1',
            getManifest: () => manifest,
          }),
      },
    },
  )
  await flushPromises()
  await vi.waitFor(() => {
    expect(wrapper.find('.probe-btn').exists()).toBe(true)
  })
  return { wrapper, runtime }
}

/** 验证宿主在不同联动规则配置下的可点击外观。 */
describe('可点击外观', () => {
  /** 验证配置联动规则后输出 interactive 元信息与按钮语义角色。 */
  it('配了规则才有 interactive 与 role=button', async () => {
    const { wrapper } = await mountWith(manifestOf({ hostClickable: true }), [
      clickRule({ type: 'toggle', targets: ['target'] }),
    ])

    expect(lastMeta?.interactive).toBe(true)
    expect(wrapper.get('.dt-module').attributes('role')).toBe('button')
    wrapper.unmount()
  })

  /** 验证未配置联动规则时不呈现可点击外观。 */
  it('没配规则时不摆可点击外观', async () => {
    const { wrapper } = await mountWith(manifestOf({ hostClickable: true }), [])

    expect(lastMeta?.interactive).toBe(false)
    expect(wrapper.get('.dt-module').attributes('role')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证缺少联动运行时时 interactive 保持缺席。 */
  it('无引擎时 interactive 缺席——设计态不该看到可点击外观', async () => {
    const { wrapper } = await mountWith(
      manifestOf({ hostClickable: true }),
      null,
    )

    expect(lastMeta?.interactive).toBeUndefined()
    expect(wrapper.get('.dt-module').attributes('role')).toBeUndefined()
    wrapper.unmount()
  })
})

/** 验证子组件与宿主点击/键盘事件的联动转发行为。 */
describe('事件转发', () => {
  /** 验证子组件上抛的事件转发给联动运行时。 */
  it('子项上抛带值转发给引擎', async () => {
    const { wrapper, runtime } = await mountWith(manifestOf(), [
      clickRule({ type: 'hide', targets: ['target'] }),
    ])
    expect(runtime?.isVisible('target')).toBe(true)

    await wrapper.get('.probe-btn').trigger('click')

    expect(runtime?.isVisible('target')).toBe(false)
    wrapper.unmount()
  })

  /** 验证整块可点模块的宿主点击与 Enter 键都会触发联动。 */
  it('整块可点：宿主点击与键盘都上抛 click', async () => {
    const { wrapper, runtime } = await mountWith(
      manifestOf({ hostClickable: true }),
      [clickRule({ type: 'toggle', targets: ['target'] })],
    )

    await wrapper.get('.dt-module').trigger('click')
    expect(runtime?.isVisible('target')).toBe(false)

    await wrapper.get('.dt-module').trigger('keydown', { key: 'Enter' })
    expect(runtime?.isVisible('target')).toBe(true)
    wrapper.unmount()
  })

  /** 验证子组件阻止冒泡后宿主不会重复触发切换动作。 */
  it('子项吞掉冒泡后宿主不再兜底捕获——toggle 不会自我抵消', async () => {
    const { wrapper, runtime } = await mountWith(
      manifestOf({ hostClickable: true }),
      [clickRule({ type: 'toggle', targets: ['target'] })],
    )

    await wrapper.get('.probe-btn').trigger('click')

    expect(runtime?.isVisible('target')).toBe(false)
    wrapper.unmount()
  })
})
