/** @fileoverview 房间工作流的读取、恢复、训练与版本采用。 */
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  RouterLinkStub,
} from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as modeling from '@/api/modeling'
import { useAuthStore } from '@/stores/auth'
import Workflows from '@/pages/Hvac/PredictionStudio/components/RoomWorkflows.vue'
import Use from '@/pages/Hvac/PredictionStudio/components/UseVersionDialog.vue'
import {
  workflow,
  room,
  frozen,
  clickButton,
} from '@/testing/hvacStudioFixtures'
vi.mock('@/api/modeling')
vi.mock('@/pages/Modeling/Runs/components/RunResultsDialog.vue', () => ({
  __esModule: true,
  default: {
    name: 'RunResultsDialog',
    props: ['run', 'pipelineName'],
    emits: ['close'],
    template:
      '<div data-test="run-results-dialog"><button type="button" data-test="close-results" @click="$emit(\'close\')">关闭</button></div>',
  },
}))
enableAutoUnmount(afterEach)
const history = { items: [frozen()], next: null, has_more: false }
const workflows = {
  items: [workflow, { ...workflow, id: 'second', name: '关机工作流' }],
  total: 2,
  page: 1,
  size: 50,
}
beforeEach(() => {
  vi.resetAllMocks()
  setActivePinia(createPinia())
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
  vi.mocked(modeling.listModelingPipelines).mockResolvedValue(workflows)
  vi.mocked(modeling.listModelingRunHistory).mockResolvedValue(history)
  vi.mocked(modeling.startModelingRun).mockResolvedValue(frozen())
})
/** 挂载房间工作流列表组件。 */
const open = () =>
  mount(Workflows, {
    props: { roomId: room.id, models: [] },
    global: {
      stubs: {
        RouterLink: RouterLinkStub,
        UseVersionDialog: true,
      },
    },
  })
/** 验证工作流加载失败可重试、切换工作流更新历史且触发训练。 */
it('工作流读取失败可恢复，换工作流重新加载历史，训练后刷新', async () => {
  vi.mocked(modeling.listModelingPipelines).mockRejectedValueOnce(
    new Error('offline'),
  )
  const wrapper = open()
  await flushPromises()
  await clickButton(wrapper, '重试')
  expect(wrapper.text()).toContain('最近训练')
  expect(modeling.listModelingPipelines).toHaveBeenCalledWith(
    expect.objectContaining({ hvacRoomId: room.id }),
    expect.any(AbortSignal),
  )
  const choices = wrapper.findAll('[role="radio"]')
  expect(choices.map((choice) => choice.text())).toEqual([
    workflow.name,
    '关机工作流',
  ])
  expect(choices[0]?.attributes('aria-checked')).toBe('true')
  await wrapper.get('[role="radio"][aria-checked="false"]').trigger('click')
  await flushPromises()
  expect(vi.mocked(modeling.listModelingRunHistory).mock.lastCall?.[0]).toBe(
    'second',
  )
  await clickButton(wrapper, '绑定工作流并训练')
  expect(wrapper.getComponent(Use).props('pipelineId')).toBe('second')
  expect(modeling.startModelingRun).not.toHaveBeenCalled()
})
/** 验证历史加载与训练失败给出处理入口并可查看与关闭结果弹窗。 */
it('历史请求和训练失败各给出处理入口', async () => {
  vi.mocked(modeling.listModelingRunHistory).mockRejectedValueOnce(
    new Error('offline'),
  )
  vi.mocked(modeling.startModelingRun).mockRejectedValueOnce(
    new Error('offline'),
  )
  const wrapper = open()
  await flushPromises()
  await clickButton(wrapper, '重试')
  await clickButton(wrapper, '绑定工作流并训练')
  expect(wrapper.findComponent(Use).exists()).toBe(true)
  await clickButton(wrapper, '查看结果')
  await vi.dynamicImportSettled()
  await flushPromises()
  const dialog = wrapper.getComponent({ name: 'RunResultsDialog' })
  expect(dialog.props('run')).toMatchObject({ id: frozen().id })
  expect(dialog.props('pipelineName')).toBe(workflow.name)
  await wrapper.get('[data-test="close-results"]').trigger('click')
  await flushPromises()
  expect(wrapper.find('[data-test="run-results-dialog"]').exists()).toBe(false)
})
/** 验证可从已发布版本打开采用弹窗并向外发出配置标识。 */
it('从明确版本采用模型，返回配置身份供页面跳转', async () => {
  const wrapper = open()
  await flushPromises()
  await clickButton(wrapper, '用于房间预测')
  expect(wrapper.getComponent(Use).props('run')?.published_version_id).toBe(
    'version-1',
  )
  wrapper.getComponent(Use).vm.$emit('close')
  await flushPromises()
  expect(wrapper.findComponent(Use).exists()).toBe(false)
  await clickButton(wrapper, '用于房间预测')
  wrapper.getComponent(Use).vm.$emit('created', 'config-2')
  expect(wrapper.emitted('applied')).toEqual([['config-2']])
})
/** 验证无工作流与无训练历史空态以及只读账号权限隐藏。 */
it('没有任何工作流和没有训练历史显示各自空态，只读账号没有训练动作', async () => {
  vi.mocked(modeling.listModelingPipelines).mockResolvedValueOnce({
    ...workflows,
    items: [],
    total: 0,
  })
  const empty = open()
  await flushPromises()
  expect(empty.text()).toContain('暂无预测工作流')
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(false)
  vi.mocked(modeling.listModelingRunHistory).mockResolvedValue({
    ...history,
    items: [],
  })
  const viewer = open()
  await flushPromises()
  expect(viewer.text()).toContain('尚无训练记录')
  expect(viewer.text()).not.toContain('用于房间预测')
  expect(
    viewer.findAll('button').some((item) => item.text() === '开始训练'),
  ).toBe(false)
})

/** 验证封存完成后轮询结果自动展示版本采用入口。 */
it('成功记录等待封存完成后自动出现版本采用入口', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    vi.mocked(modeling.listModelingRunHistory).mockResolvedValueOnce({
      ...history,
      items: [
        {
          ...frozen(),
          status: 'succeeded',
          publication_status: 'pending',
          published_version_id: null,
        },
      ],
    })
    const wrapper = open()
    await flushPromises()
    expect(wrapper.text()).not.toContain('用于房间预测')
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(wrapper.text()).toContain('用于房间预测')
  } finally {
    vi.useRealTimers()
  }
})
