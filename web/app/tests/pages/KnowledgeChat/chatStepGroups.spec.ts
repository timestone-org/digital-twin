/**
 * @fileoverview 知识库对话步骤分组、摘要生成与自然语言展示测试。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { ChatEntry } from '@/features/ai/conversationLog'
import type { RunnerStep } from '@/features/ai/turnRunner'
import ChatStepGroup from '@/pages/KnowledgeChat/components/ChatStepGroup.vue'
import {
  groupChatSteps,
  humanizeStep,
  summarizeStepGroup,
} from '@/pages/KnowledgeChat/scripts/chatStepGroups'

/**
 * 构造示例工具步骤对象。
 * @param over 可选覆盖字段
 */
function stepOf(over: Partial<RunnerStep> = {}): RunnerStep {
  return {
    kind: 'server_tool',
    name: over.title ?? 'kb.search',
    title: 'kb.search',
    state: 'succeeded',
    error: null,
    ...over,
  }
}

/** 步骤文案自然语言化相关测试。 */
describe('humanizeStep', () => {
  /** 验证工具名称转换为可读文案并过滤无信息摘要。 */
  it('将内部工具名翻译为自然语言并过滤 ok: true / note: "" 噪声摘要', () => {
    const first = humanizeStep(
      stepOf({ title: 'skills.load 执行成功', displaySummary: 'ok: true' }),
    )
    expect(first.title).toBe('加载操作指引')
    expect(first.displaySummary).toBeUndefined()

    const second = humanizeStep(
      stepOf({ title: 'kb.list_bases', displaySummary: 'note: ""' }),
    )
    expect(second.title).toBe('查看知识库列表')
    expect(second.displaySummary).toBeUndefined()

    expect(
      humanizeStep(
        stepOf({ title: 'kb.search', displaySummary: '返回 3 条结果' }),
      ),
    ).toMatchObject({
      title: '检索知识库内容',
      displaySummary: '返回 3 条结果',
    })
  })
})

/** 步骤分组摘要生成相关测试。 */
describe('summarizeStepGroup', () => {
  /** 验证不同执行状态与步骤组合下生成对应摘要。 */
  it('按运行中 / 失败 / 单步 / 知识库检索生成清晰摘要', () => {
    expect(
      summarizeStepGroup([
        stepOf({ title: 'kb.list_bases', state: 'succeeded' }),
        stepOf({ title: 'kb.search', state: 'running' }),
      ]),
    ).toContain('正在检索知识库（已完成 1/2 步）')

    expect(
      summarizeStepGroup([
        stepOf({ title: 'collect.search_points', state: 'running' }),
      ]),
    ).toContain('正在处理步骤（已完成 0/1 步）')

    expect(
      summarizeStepGroup([
        stepOf({ title: 'kb.search', state: 'failed' }),
        stepOf({ title: 'kb.list_bases', state: 'succeeded' }),
      ]),
    ).toBe('执行过程中有 1 步未成功（共 2 步）')

    expect(summarizeStepGroup([stepOf({ title: 'kb.search' })])).toBe(
      '检索知识库内容',
    )
    expect(
      summarizeStepGroup([
        stepOf({ title: 'skills.load' }),
        stepOf({ title: 'kb.list_bases' }),
        stepOf({ title: 'kb.search' }),
      ]),
    ).toBe('已完成知识库检索 · 共 3 步')

    expect(
      summarizeStepGroup([
        stepOf({ title: 'skills.load' }),
        stepOf({ title: 'collect.search_points' }),
      ]),
    ).toBe('已完成分析与检索 · 共 2 步')
  })
})

/** 对话步骤分组逻辑相关测试。 */
describe('groupChatSteps', () => {
  /** 验证连续工具步骤合并、直出步骤保留并在发言处断开分组。 */
  it('合并连续工具步骤、保留实时卡片直出并在发言处断开分组', () => {
    const entries: ChatEntry[] = [
      { id: 'u1', role: 'user', text: '冷却水上限？' },
      {
        id: 's1',
        role: 'step',
        text: '',
        step: stepOf({ title: 'skills.load' }),
      },
      {
        id: 's2',
        role: 'step',
        text: '',
        step: stepOf({ title: 'kb.search' }),
      },
      {
        id: 'live',
        role: 'step',
        text: '',
        step: stepOf({ title: 'live' }),
      },
      {
        id: 's3',
        role: 'step',
        text: '',
        step: stepOf({ title: 'kb.read_chunk' }),
      },
      { id: 'a1', role: 'assistant', text: '上限 65 ℃' },
    ]
    const result = groupChatSteps(entries, new Set(['live']))

    expect(result.entries.map((one) => one.id)).toEqual([
      'u1',
      's1',
      'live',
      's3',
      'a1',
    ])
    expect(result.groups.get('s1')?.map((s) => s.title)).toEqual([
      'skills.load',
      'kb.search',
    ])
    expect(result.groups.get('s3')?.map((s) => s.title)).toEqual([
      'kb.read_chunk',
    ])
    expect(result.groups.has('live')).toBe(false)
  })
})

/** 步骤折叠组组件交互相关测试。 */
describe('ChatStepGroup', () => {
  /** 验证成功步骤默认折叠且点击后展开自然语言步骤列表。 */
  it('成功步骤默认折叠成单行胶囊，点击可展开自然语言步骤列表', async () => {
    const wrapper = mount(ChatStepGroup, {
      props: {
        steps: [
          stepOf({ title: 'skills.load' }),
          stepOf({ title: 'kb.search' }),
        ],
      },
    })

    expect(
      wrapper.get('[data-test="chat-step-group-toggle"]').text(),
    ).toContain('已完成知识库检索 · 共 2 步')
    expect(wrapper.find('[data-test="chat-step-group-list"]').exists()).toBe(
      false,
    )

    await wrapper.get('[data-test="chat-step-group-toggle"]').trigger('click')
    const list = wrapper.get('[data-test="chat-step-group-list"]')
    expect(list.text()).toContain('加载操作指引')
    expect(list.text()).toContain('检索知识库内容')
    expect(list.text()).not.toContain('skills.load')
  })

  /** 验证存在失败步骤时默认展开步骤列表。 */
  it('有失败步骤时自动展开以便排查', () => {
    const wrapper = mount(ChatStepGroup, {
      props: {
        steps: [stepOf({ title: 'kb.search', state: 'failed' })],
      },
    })

    expect(wrapper.find('[data-test="chat-step-group-list"]').exists()).toBe(
      true,
    )
  })
})
