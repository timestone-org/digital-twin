/**
 * @fileoverview 模型选择下拉组件测试：验证单模型隐藏、未就绪选项禁用、档位下拉显隐、切换模型清空档位及禁用态控制。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { AssistantModelProfile, DtSelectOption } from '@dt/contracts'

import { DtSelect } from '@dt/ui'

import AiModelPicker from '@/components/ai/AiModelPicker.vue'

/**
 * 构造测试用模型配置项。
 * @param overrides 需要覆盖的字段
 */
function profile(
  overrides: Partial<AssistantModelProfile> = {},
): AssistantModelProfile {
  return {
    id: 'default',
    label: '按量计费端点',
    is_ready: true,
    has_vision: true,
    models: ['some-model'],
    efforts: [],
    ...overrides,
  }
}

// 测试用订阅模型配置
const CODEX = profile({
  id: 'codex',
  label: '订阅账号',
  has_vision: false,
  models: ['some-codex'],
  efforts: ['low', 'medium', 'high'],
})

/**
 * 挂载模型选择组件。
 * @param models 可选模型配置列表
 * @param profileId 当前选中的模型标识
 */
function picker(models: AssistantModelProfile[], profileId = 'default') {
  return mount(AiModelPicker, {
    props: { models, choice: { profile: profileId, effort: '' } },
  })
}

/** 验证模型选择下拉的显隐、选项状态与切换行为。 */
describe('模型下拉', () => {
  /** 验证仅有一路模型时不渲染选择器。 */
  it('只接了一路时整个不渲染', () => {
    expect(picker([profile()]).find('.ai-model').exists()).toBe(false)
  })

  /** 验证存在多路模型时渲染选择器。 */
  it('接了两路时摆出来', () => {
    expect(picker([profile(), CODEX]).find('.ai-model').exists()).toBe(true)
  })

  /** 验证未就绪模型展示在列表中但不可选择。 */
  it('没登录的那一路摆着但选不了', () => {
    const wrapper = picker([profile(), { ...CODEX, is_ready: false }])
    const select = wrapper.findAllComponents(DtSelect)[0]
    const options: readonly DtSelectOption[] = select?.props('options') ?? []
    const codex = options.find((one) => one.value === 'codex')
    expect(codex?.disabled).toBe(true)
    expect(codex?.label).toContain('未登录')
  })

  /** 验证选中包含档位的模型时额外展示档位选择器。 */
  it('选中带档位的那一路时多出一个档位下拉', () => {
    const one = picker([profile(), CODEX], 'default')
    expect(one.findAllComponents(DtSelect)).toHaveLength(1)
    const two = picker([profile(), CODEX], 'codex')
    expect(two.findAllComponents(DtSelect)).toHaveLength(2)
  })

  /** 验证切换模型时清空原有档位选择。 */
  it('换路时把档位一起清掉', async () => {
    const wrapper = picker([profile(), CODEX], 'codex')
    const select = wrapper.findAllComponents(DtSelect)[0]
    select?.vm.$emit('update:modelValue', 'default')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('pick')?.[0]).toEqual([
      { profile: 'default', effort: '' },
    ])
  })

  /** 验证禁用状态下两个下拉均不可操作且忽略切换事件。 */
  it('禁用时两种下拉都不可操作，过期的下拉事件也不切换', async () => {
    const wrapper = picker([profile(), CODEX], 'codex')
    await wrapper.setProps({ disabled: true })
    const selects = wrapper.findAllComponents(DtSelect)
    expect(selects.every((select) => select.props('disabled'))).toBe(true)
    selects[0]?.vm.$emit('update:modelValue', 'default')
    selects[1]?.vm.$emit('update:modelValue', 'high')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('pick')).toBeUndefined()
    wrapper.unmount()
  })
})
