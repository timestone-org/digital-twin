/** @fileoverview 首次失标试算的历史回放、人工读数、空结果及请求切换。 */
import { flushPromises, mount, enableAutoUnmount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DtDateTimeInput, DtNumberInput } from '@dt/ui'
import type { AcShutdownLoss } from '@dt/contracts'
import { BizError } from '@/api/client'
import * as hvac from '@/api/hvac'
import * as sources from '@/pages/Hvac/ModelDetail/scripts/manualReadings'
import ShutdownLossPanel from '@/pages/Hvac/ModelDetail/components/ShutdownLossPanel.vue'
import { model, STAMP } from '@/testing/modelFixtures'

const outcome: AcShutdownLoss = {
  status: 'predicted',
  sample_count: 4,
  shutdown_at: STAMP,
  predicted_loss_at: '2026-08-12T02:14:00Z',
  predicted_loss_minutes: 14,
}
const values = {
  workshop_temp_avg: null,
  workshop_humidity_avg: null,
  chilled_water_supply_temp: null,
  fresh_air_temp: null,
  fresh_air_humidity: null,
}
beforeEach(() => {
  vi.spyOn(sources, 'blankRoomReadings').mockResolvedValue(
    ['A', 'B'].map((serial) => ({
      serial,
      sampled_at: null,
      is_running: null,
      readings: values,
    })),
  )
})
enableAutoUnmount(afterEach)
afterEach(() => vi.restoreAllMocks())

/** 挂载关机失标试算面板并返回交互句柄。 */
async function open() {
  const wrapper = mount(ShutdownLossPanel, { props: { model: model() } })
  await flushPromises()
  const submit = wrapper.get('button.dt-btn')
  return {
    wrapper,
    submit,
    select: async (serial: string) => {
      const checkbox = wrapper
        .findAll('label')
        .find((label) => label.text() === serial)
      if (!checkbox) throw new Error('机组选项缺失')
      await checkbox.get('input').setValue(true)
    },
  }
}

/** 验证历史回放请求携带关机时刻与整组机号并展示同组合证据。 */
it('历史回放携带关机时刻及整组机号，并展示同组合证据', async () => {
  const call = vi.spyOn(hvac, 'predictShutdownLoss').mockResolvedValue(outcome)
  const { wrapper, submit, select } = await open()
  expect(wrapper.text()).not.toContain('历史回看')
  expect(submit.attributes('disabled')).toBeDefined()
  await select('B')
  await select('A')
  wrapper.getComponent(DtDateTimeInput).vm.$emit('update:modelValue', STAMP)
  await submit.trigger('click')
  await flushPromises()
  expect(call).toHaveBeenCalledWith(
    model().id,
    { running_set: ['A', 'B'], at: STAMP },
    expect.any(AbortSignal),
  )
  expect(wrapper.text()).toContain('14.0 分钟')
  expect(wrapper.text()).toContain('失标样本 4 条')
  expect(wrapper.text()).not.toContain('完整 5 分钟趋势不可用')
  wrapper.getComponent(DtDateTimeInput).vm.$emit('update:modelValue', '')
  await flushPromises()
  expect(wrapper.text()).not.toContain('14.0 分钟')
})

/** 验证手工读数区分合法零值与缺测并仅展示实际采用的工作流版本。 */
it('手工读数区分合法零值和缺测，只显示实际采用的工作流版本', async () => {
  const call = vi.spyOn(hvac, 'predictShutdownLoss').mockResolvedValue({
    ...outcome,
    sample_count: 0,
    workflow_model_version_id: 'published-v1',
  })
  const { wrapper, submit, select } = await open()
  await select('A')
  await select('手动录入房间工况')
  expect(submit.attributes('disabled')).toBeDefined()
  const input = wrapper
    .findAllComponents(DtNumberInput)
    .find(
      (field) =>
        field.attributes('aria-label') === '房间温度' ||
        field.find('input[aria-label="房间温度"]').exists(),
    )
  if (!input) throw new Error('房间温度输入缺失')
  input.vm.$emit('update:modelValue', 0)
  await flushPromises()
  await submit.trigger('click')
  await flushPromises()
  expect(call).toHaveBeenCalledWith(
    model().id,
    {
      running_set: ['A'],
      readings: { A: { workshop_temp_avg: 0 } },
    },
    expect.any(AbortSignal),
  )
  expect(wrapper.text()).toContain('published-v1')
  expect(wrapper.text()).not.toContain('失标样本 0 条')
})

/** 验证切换运行组合会忽略过期试算响应且样本不足时不输出预测时刻。 */
it('切换运行组合作废在途试算，缺少真实失标样本时不给出时间', async () => {
  let finish: ((value: AcShutdownLoss) => void) | undefined
  const call = vi
    .spyOn(hvac, 'predictShutdownLoss')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    .mockResolvedValue({
      status: 'insufficient_samples',
      sample_count: 2,
      shutdown_at: STAMP,
    })
  const { wrapper, submit, select } = await open()
  await select('A')
  await submit.trigger('click')
  await select('B')
  await submit.trigger('click')
  await flushPromises()
  finish?.(outcome)
  await flushPromises()
  expect(call).toHaveBeenCalledTimes(2)
  expect(wrapper.text()).toContain('样本不足')
  expect(wrapper.text()).toContain('失标样本 2 条')
  expect(wrapper.text()).not.toContain('14.0 分钟')
})

/** 验证机组读取失败可重试且试算失败时不保留此前成功结果。 */
it('读机组失败可以重试，源不可用时不保留此前成功结果', async () => {
  vi.mocked(sources.blankRoomReadings).mockRejectedValueOnce(
    new Error('机组列表不可用'),
  )
  const call = vi
    .spyOn(hvac, 'predictShutdownLoss')
    .mockResolvedValueOnce(outcome)
    .mockRejectedValueOnce(new BizError(50301, 'EMS 暂停服务', 503, 'trace'))
  const wrapper = mount(ShutdownLossPanel, { props: { model: model() } })
  await flushPromises()
  await wrapper.get('button').trigger('click')
  await flushPromises()
  await wrapper.get('input[type="checkbox"]').setValue(true)
  const submit = wrapper.get('button.dt-btn')
  await submit.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('14.0 分钟')
  await submit.trigger('click')
  await flushPromises()
  expect(call).toHaveBeenCalledTimes(2)
  expect(wrapper.text()).toContain('EMS 暂停服务')
  expect(wrapper.text()).not.toContain('14.0 分钟')
})

/** 验证各类不可试算状态回显对应原因并隐藏预计时刻输出。 */
it.each([
  ['incomplete_sources', '分钟数据源'],
  ['no_compliance', '有效的房间达标范围'],
  ['missing_readings', '无法核对'],
] as const)('回显 %s 的原因并隐藏时刻输出', async (status, message) => {
  vi.spyOn(hvac, 'predictShutdownLoss').mockResolvedValue({
    status,
    shutdown_at: STAMP,
  })
  const { wrapper, submit, select } = await open()
  await select('A')
  await submit.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain(message)
  expect(wrapper.text()).not.toContain('预计首次失标时刻')
})

/** 验证房间无机组时展示配置指引。 */
it('无机组时显示配置指引', async () => {
  vi.mocked(sources.blankRoomReadings).mockResolvedValue([])
  const wrapper = mount(ShutdownLossPanel, { props: { model: model() } })
  await flushPromises()
  expect(wrapper.text()).toContain('该房间尚未配置机组')
})

/** 验证缺少完整趋势数据时展示历史样本估计说明。 */
it('缺少完整趋势时展示历史降级依据', async () => {
  vi.spyOn(hvac, 'predictShutdownLoss').mockResolvedValue({
    ...outcome,
    is_trend_unavailable: true,
  })
  const { wrapper, submit, select } = await open()
  await select('A')
  await submit.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('停机前完整 5 分钟趋势不可用')
  expect(wrapper.text()).toContain('本次按同组合历史失标样本估计')
})
