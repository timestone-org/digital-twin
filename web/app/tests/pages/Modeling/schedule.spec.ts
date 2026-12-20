/** @fileoverview 验证工作流定时训练弹窗的加载竞态、权限约束、周期校验与保存交互。 */
import type { ModelingSchedule } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import * as ui from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as workflow from '@/api/modelingWorkflow'
import ScheduleDialog from '@/pages/Modeling/components/PipelineScheduleDialog.vue'
import { useAuthStore } from '@/stores/auth'
// 示例定时训练规则
const schedule: ModelingSchedule = {
  pipeline_id: 'p1',
  is_enabled: false,
  interval_minutes: 1440,
  auto_publish: false,
  next_run_at: null,
  last_run_at: null,
  last_run_id: null,
  last_error: null,
  revision: 3,
  updated_at: null,
}
const wrappers: VueWrapper[] = [] // 待清理的组件包装器列表
/** 挂载定时训练弹窗组件并登记卸载清理。 */
function open() {
  const wrapper = mount(ScheduleDialog, {
    props: { pipeline: null },
    global: { stubs: { teleport: true } },
  })
  wrappers.push(wrapper)
  return wrapper
}
beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
  vi.spyOn(workflow, 'getModelingSchedule').mockResolvedValue(schedule)
  vi.spyOn(workflow, 'saveModelingSchedule').mockResolvedValue({
    ...schedule,
    revision: 4,
  })
})
afterEach(() => {
  for (const wrapper of wrappers) wrapper.unmount()
  wrappers.length = 0
  vi.restoreAllMocks()
})
/** 验证保存时携带周期、首跑时刻、自动发布及修订号。 */
it('保存周期、首航时刻、自动发布选项与当前修订号', async () => {
  const wrapper = open()
  await wrapper.setProps({ pipeline: { id: 'p1', name: '能耗' } })
  await flushPromises()
  const checks = wrapper.findAllComponents(ui.DtCheckbox)
  checks[0]?.vm.$emit('update:modelValue', true)
  checks[1]?.vm.$emit('update:modelValue', true)
  wrapper.getComponent(ui.DtNumberInput).vm.$emit('update:modelValue', 10080)
  wrapper
    .getComponent(ui.DtDateTimeInput)
    .vm.$emit('update:modelValue', '2026-11-04T01:00:00Z')
  await flushPromises()
  const save = wrapper.findAll('button').find((item) => item.text() === '保存')
  await save?.trigger('click')
  await flushPromises()
  expect(workflow.saveModelingSchedule).toHaveBeenCalledWith('p1', {
    is_enabled: true,
    interval_minutes: 10080,
    auto_publish: true,
    expected_revision: 3,
    first_run_at: '2026-11-04T01:00:00Z',
  })
  expect(wrapper.emitted('close')).toHaveLength(1)
})
/** 验证缺少发布权限时禁用自动发布复选框。 */
it('无发布权限时不允许启用自动发布', async () => {
  vi.mocked(useAuthStore().can).mockImplementation(
    (codes) => !codes.includes(PERMISSION_CODES.modelingPublish),
  )
  const wrapper = open()
  await wrapper.setProps({ pipeline: { id: 'p1', name: '能耗' } })
  await flushPromises()
  expect(wrapper.findAllComponents(ui.DtCheckbox)[1]?.props('disabled')).toBe(
    true,
  )
})
/** 验证快速切换工作流时忽略先发后至的旧响应。 */
it('快速切换工作流时迟到的旧规则不能覆盖新规则', async () => {
  let finish: ((value: ModelingSchedule) => void) | undefined
  vi.mocked(workflow.getModelingSchedule).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const wrapper = open()
  await wrapper.setProps({ pipeline: { id: 'p1', name: '第一条' } })
  await wrapper.setProps({ pipeline: { id: 'p2', name: '第二条' } })
  await flushPromises()
  finish?.({ ...schedule, interval_minutes: 20 })
  await flushPromises()
  expect(wrapper.getComponent(ui.DtNumberInput).props('modelValue')).toBe(1440)
  expect(wrapper.text()).toContain('第二条')
})
/** 验证读取失败可重试且保存失败保留当前表单值。 */
it('读取失败展示重试，保存冲突保留用户配置', async () => {
  vi.mocked(workflow.getModelingSchedule).mockRejectedValueOnce(
    new Error('offline'),
  )
  vi.mocked(workflow.saveModelingSchedule).mockRejectedValue(
    new Error('conflict'),
  )
  const wrapper = open()
  await wrapper.setProps({ pipeline: { id: 'p1', name: '能耗' } })
  await flushPromises()
  expect(wrapper.text()).toContain('请求失败')
  await wrapper
    .findAll('button')
    .find((item) => item.text() === '重新加载')
    ?.trigger('click')
  await flushPromises()
  wrapper.getComponent(ui.DtNumberInput).vm.$emit('update:modelValue', 10)
  await flushPromises()
  await wrapper
    .findAll('button')
    .find((item) => item.text() === '保存')
    ?.trigger('click')
  await flushPromises()
  expect(wrapper.getComponent(ui.DtNumberInput).props('modelValue')).toBe(10)
  expect(wrapper.emitted('close')).toBeUndefined()
  expect(wrapper.text()).toContain('请求失败')
})
/** 验证挂载时已指定工作流的弹窗自动触发加载。 */
it('初始已打开的规则也会加载', async () => {
  const wrapper = mount(ScheduleDialog, {
    props: { pipeline: { id: 'p1', name: '能耗' } },
    global: { stubs: { teleport: true } },
  })
  wrappers.push(wrapper)
  await flushPromises()
  expect(workflow.getModelingSchedule).toHaveBeenCalledWith(
    'p1',
    expect.any(AbortSignal),
  )
})
/** 验证间隔低于最小值时显示错误提示并禁用保存。 */
it('间隔填得比 5 分钟短时当场说明并挡住保存，不悄悄改成 5', async () => {
  const wrapper = open()
  await wrapper.setProps({ pipeline: { id: 'p1', name: '能耗' } })
  await flushPromises()
  const input = wrapper.getComponent(ui.DtNumberInput)
  await input.find('input').setValue('3')
  await input.find('input').trigger('blur')
  await flushPromises()

  expect(input.props('error')).toContain('最短 5 分钟')
  expect(
    wrapper
      .findAll('button')
      .find((item) => item.text() === '保存')
      ?.attributes('disabled'),
  ).toBeDefined()
})
