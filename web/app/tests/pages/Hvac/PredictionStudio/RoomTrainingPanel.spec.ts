/** @fileoverview 逐房训练的评估来源、分组分母、版本权限与切换竞态。 */
import { ref } from 'vue'
import type { AcWorkflowBinding, ModelingVersion } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  RouterLinkStub,
} from '@vue/test-utils'
import * as hvac from '@/api/hvac'
import * as modeling from '@/api/modeling'
import RoomTrainingPanel from '@/pages/Hvac/PredictionStudio/components/RoomTrainingPanel.vue'
import { metrics, model } from '@/testing/modelFixtures'
import { version } from '@/testing/modelingTemplateFixtures'

const allowed = ref(true)
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ can: () => allowed.value }),
}))

const binding: AcWorkflowBinding = {
  kind: 'hvac_shutdown_loss',
  model_version_id: 'loss',
  serial: null,
  assessment: { is_eligible: true },
}
const frozen: ModelingVersion = {
  ...version,
  name: '关机失标 v2',
  metrics: { r2: -0.32, rmse: 3, mae: 2 },
}
function render(models: ReturnType<typeof model>[]) {
  return mount(RoomTrainingPanel, {
    props: { models },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}
enableAutoUnmount(afterEach)
beforeEach(() => {
  allowed.value = true
  vi.spyOn(hvac, 'listAcWorkflowBindings').mockResolvedValue([])
  vi.spyOn(modeling, 'getModelingVersion').mockResolvedValue(frozen)
})
afterEach(() => vi.restoreAllMocks())

it('没有房间配置时提供引导并跳过读取', () => {
  expect(render([]).text()).toContain('该房间尚无预测配置')
  expect(hvac.listAcWorkflowBindings).not.toHaveBeenCalled()
})
it('全部评估与非零事件保留各自的分母、原始 R² 和平方误差', async () => {
  const wrapper = render([model()])
  await flushPromises()
  expect(wrapper.get('figcaption').text()).toContain('40 次')
  expect(
    wrapper
      .findAll('tbody tr')
      .map((row) => row.findAll('td').map((cell) => cell.text())),
  ).toEqual([
    ['全部开机', '120', '0.81', '16.81', '2.1'],
    ['需等待达标', '80', '0.64', '36.00', '4.2'],
  ])
  wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', 'K11+K12')
  await flushPromises()
  expect(wrapper.text()).toContain('此组合尚无折外评估样本')
  expect(wrapper.find('tbody').exists()).toBe(false)
})
it('历史评估不伪造分组，在失败或重训时标明保存结果', async () => {
  const historical = metrics()
  historical.overall.zero_count = null
  historical.overall.hot = null
  historical.overall.r2 = null
  const wrapper = render([
    model({
      metrics: historical,
      status: 'failed',
      error: '样本不足',
      is_batch_stale: true,
    }),
  ])
  await flushPromises()
  expect(wrapper.find('figcaption').exists()).toBe(false)
  expect(
    wrapper
      .findAll('tbody tr')[1]
      ?.findAll('td')
      .map((cell) => cell.text()),
  ).toEqual(['需等待达标', '—', '—', '—', '—'])
  expect(wrapper.text()).toContain('以下为上次成功训练的结果')
  expect(wrapper.text()).toContain('样本不足')
  expect(wrapper.text()).toContain('训练后数据批次或特征口径已更新')
})
it('按组合最大全部事件误差排序，选中横条会联动分组表', async () => {
  const data = metrics()
  data.by_set['K12'] = { ...data.overall, mae: 8 }
  const wrapper = render([model({ metrics: data })])
  await flushPromises()
  const bars = wrapper.findAll('button[aria-pressed]')
  expect(
    bars.map((bar) => bar.attributes('aria-label')?.split('，')[0]),
  ).toEqual(['K12', 'K11'])
  await bars[1]?.trigger('click')
  expect(wrapper.findAll('tbody tr')[0]?.text()).toContain('110')
  expect(bars[1]?.attributes('aria-pressed')).toBe('true')
})
it('关机配置仅显示对应绑定的冻结评估，链接定位到生成版本的训练记录', async () => {
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([
    { ...binding, kind: 'hvac_startup', model_version_id: 'start' },
    binding,
  ])
  const wrapper = render([
    model({ prediction_mode: 'shutdown', status: 'not_requested' }),
  ])
  await flushPromises()
  expect(wrapper.text()).not.toContain('开机达标时间')
  expect(wrapper.text()).toContain('关机失标时间 · 整个房间')
  expect(wrapper.text()).toContain('-0.32')
  expect(wrapper.text()).toContain('9.00 分钟²')
  expect(wrapper.getComponent(RouterLinkStub).props('to')).toEqual({
    path: '/modeling/pipelines/' + frozen.pipeline_id,
    query: { run_id: frozen.run_id },
  })
})
it('切换配置时迟到的评估不会污染另一房间配置', async () => {
  let finish: (result: ModelingVersion) => void = () => {
    throw new Error('请求尚未发出')
  }
  const pending = new Promise<ModelingVersion>((resolve) => {
    finish = resolve
  })
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValueOnce([binding])
  vi.mocked(modeling.getModelingVersion).mockReturnValue(pending)
  const wrapper = render([
    model(),
    model({ id: 'm2', name: '夜班', metrics: null, status: 'training' }),
  ])
  await flushPromises()
  wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === '预测配置')
    ?.vm.$emit('update:modelValue', 'm2')
  await flushPromises()
  finish(frozen)
  await flushPromises()
  expect(wrapper.text()).toContain('夜班')
  expect(wrapper.text()).toContain('本配置还没有可展示的开机折外评估')
  expect(wrapper.text()).not.toContain(frozen.name)
})
it('仅查看空调权限读到绑定范围，跳过建模版本请求', async () => {
  allowed.value = false
  vi.mocked(hvac.listAcWorkflowBindings).mockResolvedValue([
    {
      ...binding,
      serial: 'AC3',
      assessment: { is_eligible: false, reason: '配置已变化' },
    },
  ])
  const wrapper = render([model()])
  await flushPromises()
  expect(wrapper.text()).toContain('AC3')
  expect(wrapper.text()).toContain('配置已变化')
  expect(wrapper.text()).toContain('需要分析建模查看权限')
  expect(modeling.getModelingVersion).not.toHaveBeenCalled()
})
it('绑定与版本读取分别可以重试，未保存的评估值显示缺失', async () => {
  vi.mocked(hvac.listAcWorkflowBindings)
    .mockRejectedValueOnce(new Error('绑定读取失败'))
    .mockResolvedValue([binding])
  vi.mocked(modeling.getModelingVersion)
    .mockRejectedValueOnce(new Error('版本读取失败'))
    .mockResolvedValue({ ...frozen, metrics: {} })
  const wrapper = render([model()])
  await flushPromises()
  const click = async (label: string) => {
    const button = wrapper
      .findAll('button')
      .find((item) => item.text() === label)
    expect(button).toBeDefined()
    await button?.trigger('click')
    await flushPromises()
  }
  await click('重新读取绑定')
  await click('重新读取评估')
  expect(wrapper.findAll('dd').map((item) => item.text())).toEqual([
    '—',
    '—',
    '—',
  ])
})
