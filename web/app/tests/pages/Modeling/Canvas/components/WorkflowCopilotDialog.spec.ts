/** @fileoverview 工作流助手对话弹窗测试，覆盖提问输入、状态流转、建议采纳与答复复制。 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'

import WorkflowCopilotDialog from '@/pages/Modeling/Canvas/components/WorkflowCopilotDialog.vue'
import type { WorkflowCopilotContext } from '@/pages/Modeling/Canvas/scripts/workflowCopilotView'

enableAutoUnmount(afterEach)

const context: WorkflowCopilotContext = {
  nodeCount: 3,
  edgeCount: 2,
  feedback: { label: '最近运行 · 失败', detail: '重采样缺少时间列' },
  includeFeedback: true,
}

/** 挂载默认属性的工作流助手对话弹窗。 */
function mountDialog() {
  return mount(WorkflowCopilotDialog, {
    attachTo: document.body,
    props: {
      open: true,
      messages: [],
      phase: null,
      error: '',
      context,
      proposal: null,
      isApplyDisabled: false,
    },
    global: { stubs: { teleport: true } },
  })
}

/**
 * 按按钮文案查找弹窗内操作按钮。
 * @param wrapper 组件包装器
 * @param label 目标按钮文本
 */
function action(wrapper: ReturnType<typeof mountDialog>, label: string) {
  const button = wrapper.findAll('button').find((item) => item.text() === label)
  if (!button) throw new Error(`缺少操作按钮 ${label}`)
  return button
}

/** 验证起步问题可编辑且输入法组合态不触发快捷发送。 */
it('起步问题可直接编辑，组合输入不会触发快捷发送', async () => {
  const wrapper = mountDialog()
  const question = wrapper.get('textarea')
  await action(wrapper, '从分析目标搭建').trigger('click')
  expect(question.element.value).toContain('分析目标搭建工作流')
  expect(document.activeElement).toBe(question.element)
  expect(wrapper.emitted('submit')).toBeUndefined()
  await question.setValue('  预测单位能耗  ')
  await question.trigger('keydown', {
    key: 'Enter',
    ctrlKey: true,
    isComposing: true,
  })
  expect(wrapper.emitted('submit')).toBeUndefined()
  await question.trigger('keydown', { key: 'Enter', ctrlKey: true })
  expect(wrapper.emitted('submit')).toEqual([['预测单位能耗']])
  expect(question.element.value).toBe('')
})

/** 验证关闭并重新打开同一工作流弹窗时保留未发送草稿。 */
it('重新打开同一工作流时保留尚未发送的问题', async () => {
  const wrapper = mountDialog()
  await wrapper.get('textarea').setValue('请检查时间窗口')
  await wrapper.setProps({ open: false })
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  await wrapper.setProps({ open: true })
  expect(wrapper.get('textarea').element.value).toBe('请检查时间窗口')
})

/** 验证展示运行错误摘要并允许用户在请求途中取消。 */
it('显示本次运行的错误并允许取消在途请求', async () => {
  const wrapper = mountDialog()
  expect(wrapper.text()).toContain('3 个算子 · 2 条连线')
  expect(wrapper.text()).toContain('重采样缺少时间列')
  await wrapper.get('input[type="checkbox"]').setValue(false)
  expect(wrapper.emitted('set-feedback')).toEqual([[false]])
  await wrapper.setProps({ phase: 'submitting' })
  expect(
    wrapper.get('input[type="checkbox"]').attributes('disabled'),
  ).toBeDefined()
  await action(wrapper, '停止').trigger('click')
  expect(wrapper.emitted('cancel')).toEqual([[]])
})

/** 验证回合阶段提示随状态更新并在答复到达后清除等待态。 */
it('随回合阶段更新对话状态，收到答复后清除等待提示', async () => {
  const wrapper = mountDialog()
  await wrapper.setProps({ phase: 'reading_context' })
  expect(wrapper.get('[role="log"]').text()).toContain('正在读取工作流上下文')
  await wrapper.setProps({ phase: 'waiting_for_model' })
  expect(wrapper.get('[role="log"]').text()).toContain('正在等待模型答复')
  await wrapper.setProps({ phase: 'validating' })
  expect(wrapper.get('[role="log"]').text()).toContain('正在检查模型建议')
  await wrapper.setProps({
    phase: null,
    messages: [{ id: '1', role: 'assistant', text: '请确认目标列。' }],
  })
  expect(wrapper.get('[role="log"]').text()).toContain('请确认目标列。')
  expect(wrapper.get('[role="log"]').text()).not.toContain('正在检查模型建议')
})

/** 验证提案变更、校验问题与草稿过期提示展示且仅在可用时由用户触发应用。 */
it('明确显示变更、校验问题和草稿过期原因，应用由用户触发', async () => {
  const wrapper = mountDialog()
  expect(action(wrapper, '应用到画布').attributes('disabled')).toBeDefined()
  await wrapper.setProps({
    proposal: {
      summary: '补齐评估流程',
      changes: [
        {
          id: 'test-split',
          kind: 'add',
          label: '时间切分',
          detail: '保留最后 20% 作为测试集',
        },
      ],
      problems: ['请确认目标列'],
      checks: ['比较相同测试时间窗内的误差'],
    },
    isApplyDisabled: true,
    applyBlockReason: '画布已更新，请基于新的草稿重新生成。',
  })
  expect(wrapper.text()).toContain('请确认目标列')
  expect(wrapper.text()).toContain('比较相同测试时间窗内的误差')
  await wrapper.setProps({ phase: 'validating' })
  expect(wrapper.text()).toContain('正在校验画布建议')
  expect(action(wrapper, '应用到画布').attributes('disabled')).toBeDefined()
  await wrapper.setProps({ phase: null })
  expect(wrapper.text()).toContain('画布已更新')
  expect(action(wrapper, '应用到画布').attributes('disabled')).toBeDefined()
  expect(wrapper.emitted('apply')).toBeUndefined()
  await wrapper.setProps({ isApplyDisabled: false, applyBlockReason: '' })
  await action(wrapper, '应用到画布').trigger('click')
  expect(wrapper.emitted('apply')).toEqual([[]])
})

/** 验证助手答复按 Markdown 渲染、支持复制且同步反映执行阶段。 */
it('工作流助手答复按 Markdown 渲染、支持一键复制并反映阶段状态', async () => {
  vi.useFakeTimers()
  try {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const wrapper = mountDialog()
    await wrapper.setProps({ phase: 'reading_context' })
    expect(wrapper.text()).toContain('读取上下文')
    await wrapper.setProps({ phase: 'waiting_for_model' })
    expect(wrapper.text()).toContain('思考中')
    await wrapper.setProps({
      phase: null,
      messages: [
        { id: 'm1', role: 'assistant', text: '建议增加 **时间切分** 节点。' },
      ],
    })
    expect(wrapper.find('strong').text()).toBe('时间切分')
    await wrapper.get('button[aria-label="复制回答"]').trigger('click')
    await Promise.resolve()
    expect(writeText).toHaveBeenCalledWith('建议增加 **时间切分** 节点。')
    vi.advanceTimersByTime(1900)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('button[aria-label="复制回答"]').exists()).toBe(true)
    await wrapper.get('button[aria-label="复制回答"]').trigger('click')
    await Promise.resolve()
    wrapper.unmount()
  } finally {
    vi.useRealTimers()
  }
})
