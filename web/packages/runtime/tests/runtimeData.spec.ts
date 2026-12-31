/**
 * @fileoverview 运行时数据源注入与默认空数据源行为测试。
 */
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { describe, expect, it } from 'vitest'

import type { BindingValueReader } from '../src/moduleValues'
import {
  emptyRuntimeData,
  provideRuntimeData,
  useRuntimeData,
} from '../src/runtimeData'
import { fakeBinding } from '../src/testing/fixtures'

// 测试用点位绑定夹具
const BINDING = fakeBinding({
  id: 'b1',
  fieldKey: 'power',
  sourceKind: 'opcua',
})

/** 用于渲染注入数据源读取结果的探针子组件。 */
const Probe = {
  name: 'RuntimeDataProbe',
  /** 读取测试绑定并渲染结果文本。 */
  setup() {
    const slot = useRuntimeData().readBinding()(BINDING, {})
    const text = slot.state === 'error' ? slot.message : slot.state
    return () => h('i', { class: 'probe' }, text)
  },
}

/**
 * 挂载探针宿主组件并可选注入读取器。
 * @param reader 可选绑定值读取器
 */
function mountProbe(reader?: BindingValueReader) {
  const Host = defineComponent({
    name: 'RuntimeDataHost',
    /** 按需提供数据源上下文并渲染探针组件。 */
    setup() {
      if (reader !== undefined)
        provideRuntimeData({ readBinding: () => reader })
      return () => h(Probe)
    },
  })
  return mount(Host)
}

/** 验证数据源上下文注入与缺省回退行为。 */
describe('取数源的注入', () => {
  /** 验证未注入数据源时返回明确的错误提示。 */
  it('没装配时每条绑定都说得出为什么读不到', () => {
    expect(mountProbe().get('.probe').text()).toBe('未配置数据读取来源')
  })

  /** 验证注入数据源后优先使用提供的读取器。 */
  it('装配之后走应用壳那份读取器', () => {
    const wrapper = mountProbe(() => ({ state: 'ok', value: 42 }))

    expect(wrapper.get('.probe').text()).toBe('ok')
  })

  /** 验证默认空数据源直接返回未配置错误。 */
  it('诚实空源本身就是一个可直接调用的读取器', () => {
    const slot = emptyRuntimeData().readBinding()(BINDING, {})

    expect(slot).toEqual({ state: 'error', message: '未配置数据读取来源' })
  })
})
