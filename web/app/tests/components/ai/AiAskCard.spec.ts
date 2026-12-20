/**
 * @fileoverview AiAskCard 提问卡片组件交互与已答态渲染测试。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { AssistantAskAnswer, AssistantAskRequest } from '@dt/contracts'
import { DtInput } from '@dt/ui'

import AiAskCard from '@/components/ai/AiAskCard.vue'
import type { AskEntry } from '@/features/ai/conversationLog'

/**
 * 构造测试用提问请求对象。
 * @param overrides 可选字段覆盖项
 */
function request(
  overrides: Partial<AssistantAskRequest> = {},
): AssistantAskRequest {
  return {
    question: '这一格的值从哪来？',
    options: [
      { value: 'opcua', label: '实时点位', hint: '直接读采集' },
      { value: 'dataset', label: '台账列' },
    ],
    allow_multiple: false,
    allow_free_text: false,
    free_text_label: null,
    ...overrides,
  }
}

/**
 * 构造测试用提问记录项。
 * @param overrides 提问记录覆盖项
 * @param requestOverrides 提问请求覆盖项
 */
function entry(
  overrides: Partial<AskEntry> = {},
  requestOverrides: Partial<AssistantAskRequest> = {},
): AskEntry {
  return { request: request(requestOverrides), answer: null, ...overrides }
}

/**
 * 挂载提问卡片组件并返回包装器。
 * @param ask 提问记录项
 */
function mountCard(ask: AskEntry) {
  return mount(AiAskCard, { props: { ask } })
}

/**
 * 提取卡片已触发的回答事件载荷列表。
 * @param wrapper 组件挂载包装器
 */
function answers(wrapper: ReturnType<typeof mountCard>): AssistantAskAnswer[] {
  const emitted = wrapper.emitted('answer') ?? []
  return emitted.map((one) => (one as [AssistantAskAnswer])[0])
}

/** 提问卡片待答态交互测试。 */
describe('提问卡片', () => {
  /** 验证问题标题、选项文本与补充说明正常渲染。 */
  it('问题与每个选项都摆出来，带各自的补充说明', () => {
    const wrapper = mountCard(entry())
    expect(wrapper.text()).toContain('这一格的值从哪来？')
    expect(wrapper.findAll('.ai-ask__option')).toHaveLength(2)
    expect(wrapper.text()).toContain('直接读采集')
  })

  /** 验证单选模式点击选项即刻提交答案。 */
  it('单选点一下就是答案，不用再按确定', async () => {
    const wrapper = mountCard(entry())
    await wrapper.findAll('.ai-ask__option')[0]?.trigger('click')

    expect(answers(wrapper)).toEqual([
      { picked: ['opcua'], free_text: null, is_cancelled: false },
    ])
  })

  /** 验证单选模式不渲染确认按钮。 */
  it('单选时不摆确定键：多一步点击就把主路变长了', () => {
    const wrapper = mountCard(entry())
    expect(wrapper.text()).not.toContain('确定')
  })

  /** 验证多选模式选中选项后通过确认按钮统一提交。 */
  it('多选点亮之后由确定一次交上去', async () => {
    const wrapper = mountCard(entry({}, { allow_multiple: true }))
    const options = wrapper.findAll('.ai-ask__option')
    await options[0]?.trigger('click')
    await options[1]?.trigger('click')
    expect(answers(wrapper)).toEqual([])

    await wrapper.find('.ai-ask__acts button').trigger('click')
    expect(answers(wrapper)).toEqual([
      { picked: ['opcua', 'dataset'], free_text: null, is_cancelled: false },
    ])
  })

  /** 验证多选模式再次点击已选选项可取消选中。 */
  it('多选再点一下取消点亮', async () => {
    const wrapper = mountCard(entry({}, { allow_multiple: true }))
    const first = wrapper.findAll('.ai-ask__option')[0]
    await first?.trigger('click')
    expect(first?.attributes('aria-pressed')).toBe('true')
    await first?.trigger('click')
    expect(first?.attributes('aria-pressed')).toBe('false')
  })

  /** 验证未选择任何选项时确认按钮处于禁用状态。 */
  it('一个都没选时确定是禁着的', () => {
    const wrapper = mountCard(entry({}, { allow_multiple: true }))
    expect(
      wrapper.find('.ai-ask__acts button').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证自由输入提交前会去除首尾空白。 */
  it('自由输入的那句话交在 free_text 里，两头空白削掉', async () => {
    const wrapper = mountCard(
      entry({}, { allow_free_text: true, free_text_label: '写个名字' }),
    )
    await wrapper.findComponent(DtInput).setValue('  一号机组  ')
    await wrapper.find('.ai-ask__acts button').trigger('click')

    expect(answers(wrapper)).toEqual([
      { picked: [], free_text: '一号机组', is_cancelled: false },
    ])
  })

  /** 验证启用自由输入时仍可直接点击选项提交。 */
  it('给了输入框也仍然能一键点选项', async () => {
    const wrapper = mountCard(entry({}, { allow_free_text: true }))
    await wrapper.findAll('.ai-ask__option')[0]?.trigger('click')

    expect(answers(wrapper)).toEqual([
      { picked: ['opcua'], free_text: null, is_cancelled: false },
    ])
  })

  /** 验证未启用自由输入时不渲染文本输入框。 */
  it('没开自由输入时不渲染输入框', () => {
    expect(mountCard(entry()).findComponent(DtInput).exists()).toBe(false)
  })

  /** 验证点击自定义回复按钮触发取消回执。 */
  it('「我自己说」回的是取消，那是正常回执', async () => {
    const wrapper = mountCard(entry())
    await wrapper.find('.ai-ask__mine').trigger('click')

    expect(answers(wrapper)).toEqual([
      { picked: [], free_text: null, is_cancelled: true },
    ])
  })
})

/** 提问卡片已答态展示测试。 */
describe('答完之后', () => {
  /** 验证已答态收起选项按钮并展示所选标签文案。 */
  it('按钮收起，只留一行「你选了：…」，且用的是选项的字面', () => {
    const wrapper = mountCard(
      entry({
        answer: {
          picked: ['dataset'],
          free_text: null,
          is_cancelled: false,
        },
      }),
    )
    expect(wrapper.findAll('.ai-ask__option')).toHaveLength(0)
    expect(wrapper.find('.ai-ask__answer').text()).toBe('已选择 台账列')
  })

  /** 验证已答态同时展示选中标签与自由输入文本。 */
  it('自己写的那句也留在这一行上', () => {
    const wrapper = mountCard(
      entry({
        answer: {
          picked: ['opcua'],
          free_text: '一号机组',
          is_cancelled: false,
        },
      }),
    )
    expect(wrapper.find('.ai-ask__answer').text()).toBe(
      '已选择 实时点位、一号机组',
    )
  })

  /** 验证已取消状态展示自定义回复提示并隐藏操作按钮。 */
  it('取消之后写的是「自己讲」，不是一片空白', () => {
    const wrapper = mountCard(
      entry({
        answer: { picked: [], free_text: null, is_cancelled: true },
      }),
    )
    expect(wrapper.find('.ai-ask__answer').text()).toContain('自定义回复')
    expect(wrapper.find('.ai-ask__mine').exists()).toBe(false)
  })

  /** 验证未知选项值在已答态原样展示。 */
  it('认不出的取值退回原样，不留空字符串', () => {
    const wrapper = mountCard(
      entry({
        answer: { picked: ['gone'], free_text: null, is_cancelled: false },
      }),
    )
    expect(wrapper.find('.ai-ask__answer').text()).toBe('已选择 gone')
  })
})
