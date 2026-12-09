/** @fileoverview 从默认图创建、训练及采用版本的事务边界与表单交互。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { DtCheckbox, DtSelect } from '@dt/ui'
import * as hvac from '@/api/hvac'
import * as modeling from '@/api/modeling'
import { useAuthStore } from '@/stores/auth'
import Create from '@/pages/Hvac/PredictionStudio/components/WorkflowCreateDialog.vue'
import Use from '@/pages/Hvac/PredictionStudio/components/UseVersionDialog.vue'
import PlanCombination from '@/features/hvac/PlanCombination.vue'
import {
  room,
  workflow,
  service,
  frozen,
  batchList,
  clickButton,
  dialogStubs,
} from '@/testing/hvacStudioFixtures'
vi.mock('@/api/hvac')
vi.mock('@/api/modeling')
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  setActivePinia(createPinia())
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
  vi.mocked(hvac.getStartupBatches).mockResolvedValue(batchList)
  vi.mocked(hvac.createAcModel).mockResolvedValue(service)
  vi.mocked(modeling.createModelingPipeline).mockResolvedValue({
    ...workflow,
    graph: frozen().graph,
  })
  vi.mocked(modeling.startModelingRun).mockResolvedValue(frozen())
})
const openCreate = (hasService = true) =>
  mount(Create, {
    props: { room, models: hasService ? [service] : [] },
    global: { stubs: dialogStubs },
  })
async function openUse(training = frozen()) {
  vi.mocked(modeling.getModelingRun).mockResolvedValue(training)
  const wrapper = mount(Use, {
    props: { roomId: room.id, run: training, workflowName: workflow.name },
    global: { stubs: dialogStubs },
  })
  await flushPromises()
  return wrapper
}
it('按已有预测配置建立独立的工作流，编辑前不启动训练', async () => {
  const wrapper = openCreate()
  await clickButton(wrapper, '调整训练参数')
  expect(wrapper.text()).toContain('66 天')
  expect(wrapper.getComponent(DtSelect).props('modelValue')).toBe(service.id)
  await wrapper.get('input[type="text"]').setValue('早班预测')
  await clickButton(wrapper, '创建并编辑')
  expect(wrapper.emitted('created')).toEqual([[workflow.id]])
  expect(
    vi.mocked(modeling.createModelingPipeline).mock.lastCall?.[0],
  ).toMatchObject({
    name: '早班预测',
    graph: {
      nodes: expect.arrayContaining([
        expect.objectContaining({
          config: expect.objectContaining({ precomputed_batch_id: 'batch-1' }),
        }),
      ]),
    },
  })
  expect(modeling.startModelingRun).not.toHaveBeenCalled()
})
it('可重新读批次并添加、移除或清空默认服务组合', async () => {
  vi.mocked(hvac.getStartupBatches).mockRejectedValueOnce(new Error('offline'))
  const wrapper = openCreate()
  await clickButton(wrapper, '调整训练参数')
  await clickButton(wrapper, '重试')
  wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', '')
  await flushPromises()
  const picker = wrapper.getComponent(PlanCombination)
  picker.vm.$emit('add', ['K12', 'K11'])
  picker.vm.$emit('add', ['K11', 'K12'])
  await flushPromises()
  expect(wrapper.findAll('[aria-label="移除组合 K11 + K12"]')).toHaveLength(1)
  await wrapper.get('[aria-label="移除组合 K11 + K12"]').trigger('click')
  await clickButton(wrapper, '收起训练参数')
  await clickButton(wrapper, '创建并训练')
  expect(wrapper.emitted('trained')).toEqual([[workflow.id]])
})
it('仅保存成功的关机图在提交训练失败后保留查证入口', async () => {
  vi.mocked(modeling.startModelingRun).mockRejectedValue(new Error('offline'))
  const wrapper = openCreate(false)
  await clickButton(wrapper, '调整训练参数')
  await wrapper.get('input[value="hvac_shutdown_loss"]').setValue()
  await clickButton(wrapper, '创建并训练')
  expect(wrapper.text()).toContain('工作流已保存')
  await clickButton(wrapper, '查看训练记录')
  expect(wrapper.emitted('trained')).toEqual([[workflow.id]])
  expect(modeling.createModelingPipeline).toHaveBeenCalledTimes(1)
})
it('冻结组合直接采用训练版本，同请求重放及改名后采用不同幂等键', async () => {
  vi.mocked(hvac.createAcModel)
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new Error('offline'))
  const wrapper = await openUse()
  await clickButton(wrapper, '使用此版本')
  await clickButton(wrapper, '使用此版本')
  await wrapper.get('input[type="text"]').setValue('早班采用')
  await clickButton(wrapper, '使用此版本')
  const calls = vi.mocked(hvac.createAcModel).mock.calls
  expect(calls[0]?.[1]).toBeTruthy()
  expect(calls[1]?.[1]).toBe(calls[0]?.[1])
  expect(calls[2]?.[1]).not.toBe(calls[0]?.[1])
  expect(calls[2]?.[0]).toMatchObject({
    room_id: room.id,
    name: '早班采用',
    startup_workflow_version_id: 'version-1',
    serving_sets: [['K11']],
  })
  expect(wrapper.emitted('created')).toEqual([[service.id]])
})
it('无冻结组合时可勾选观测组合，也可添加新的组合', async () => {
  const wrapper = await openUse(frozen(true, []))
  expect(wrapper.text()).toContain('K11')
  const check = wrapper.getComponent(DtCheckbox)
  check.vm.$emit('update:modelValue', true)
  check.vm.$emit('update:modelValue', false)
  wrapper.getComponent(PlanCombination).vm.$emit('add', ['K11', 'K12'])
  await flushPromises()
  await clickButton(wrapper, '使用此版本')
  expect(vi.mocked(hvac.createAcModel).mock.lastCall?.[0].serving_sets).toEqual(
    [['K11', 'K12']],
  )
})
it('开机无覆盖目录时展示手动选组，关机版本不要求组合', async () => {
  vi.mocked(hvac.getStartupBatches).mockRejectedValue(new Error('offline'))
  const startup = await openUse(frozen(true, []))
  expect(startup.text()).toContain('可手动添加')
  const shutdown = await openUse(frozen(false))
  await clickButton(shutdown, '使用此版本')
  expect(vi.mocked(hvac.createAcModel).mock.lastCall?.[0]).toMatchObject({
    prediction_mode: 'shutdown',
    shutdown_workflow_version_id: 'version-1',
  })
})
it('详情读取失败可重试，不兼容的训练来源给出原因', async () => {
  const bad = frozen()
  const source = bad.graph.nodes[0]
  if (!source) throw new Error('缺少源')
  source.config['room_id'] = 'other'
  const wrapper = await openUse(bad)
  expect(wrapper.text()).toContain('与当前房间不匹配')
  vi.mocked(modeling.getModelingRun).mockResolvedValue(frozen())
  await clickButton(wrapper, '重新读取')
  await clickButton(wrapper, '取消')
  expect(wrapper.emitted('close')).toHaveLength(1)
})
