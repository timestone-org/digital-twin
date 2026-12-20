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
/**
 * 挂载创建工作流弹窗组件。
 * @param hasService 是否提供已有预测配置
 */
const openCreate = (hasService = true) =>
  mount(Create, {
    props: { room, models: hasService ? [service] : [] },
    global: { stubs: dialogStubs },
  })
/**
 * 挂载采用版本弹窗并等待初始详情加载完成。
 * @param training 训练运行记录夹具
 */
async function openUse(training = frozen()) {
  vi.mocked(modeling.getModelingRun).mockResolvedValue(training)
  const wrapper = mount(Use, {
    props: {
      roomId: room.id,
      run: training,
      workflowName: workflow.name,
      pipelineId: workflow.id,
      models: [service],
    },
    global: { stubs: dialogStubs },
  })
  await flushPromises()
  return wrapper
}
/** 验证创建房间工作流时在选择预测配置前不直接启动训练。 */
it('房间工作流在选择预测配置前不会提交训练', async () => {
  const wrapper = openCreate()
  await clickButton(wrapper, '调整训练参数')
  await clickButton(wrapper, '创建并绑定')
  expect(wrapper.emitted('trained')).toEqual([[workflow.id]])
  expect(modeling.startModelingRun).not.toHaveBeenCalled()
})
/** 验证采用冻结组合版本时的幂等键重放与修改名称后更新机制。 */
it('冻结组合直接采用训练版本，同请求重放及改名后采用不同幂等键', async () => {
  vi.mocked(hvac.createAcModel)
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new Error('offline'))
  const wrapper = await openUse()
  await clickButton(wrapper, '采用此版本')
  await clickButton(wrapper, '采用此版本')
  await wrapper.get('input[type="text"]').setValue('早班采用')
  await clickButton(wrapper, '采用此版本')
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
/** 验证无冻结组合时支持勾选观测组合或手动添加新组合。 */
it('无冻结组合时可勾选观测组合，也可添加新的组合', async () => {
  const wrapper = await openUse(frozen(true, []))
  expect(wrapper.text()).toContain('K11')
  const check = wrapper.getComponent(DtCheckbox)
  check.vm.$emit('update:modelValue', true)
  check.vm.$emit('update:modelValue', false)
  wrapper.getComponent(PlanCombination).vm.$emit('add', ['K11', 'K12'])
  await flushPromises()
  await clickButton(wrapper, '采用此版本')
  expect(vi.mocked(hvac.createAcModel).mock.lastCall?.[0].serving_sets).toEqual(
    [['K11', 'K12']],
  )
})
/** 验证开机无覆盖目录时允许手动选组，关机版本不要求组合。 */
it('开机无覆盖目录时展示手动选组，关机版本不要求组合', async () => {
  vi.mocked(hvac.getStartupBatches).mockRejectedValue(new Error('offline'))
  const startup = await openUse(frozen(true, []))
  expect(startup.text()).toContain('可手动添加')
  const shutdown = await openUse(frozen(false))
  await clickButton(shutdown, '采用此版本')
  expect(vi.mocked(hvac.createAcModel).mock.lastCall?.[0]).toMatchObject({
    prediction_mode: 'shutdown',
    shutdown_workflow_version_id: 'version-1',
  })
})
/** 验证详情读取失败可重试且不兼容来源展示具体原因。 */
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

/** 验证选择已有配置采用版本时更新原配置并保留其身份。 */
it('采用版本更新所选配置并保留原配置身份', async () => {
  const wrapper = await openUse()
  vi.mocked(hvac.adoptAcVersion).mockResolvedValue(service)
  wrapper.getComponent(DtSelect).vm.$emit('update:modelValue', service.id)
  await flushPromises()
  await clickButton(wrapper, '采用此版本')
  expect(hvac.adoptAcVersion).toHaveBeenCalledWith(
    service.id,
    'version-1',
    expect.any(String),
  )
  expect(hvac.createAcModel).not.toHaveBeenCalled()
  expect(wrapper.emitted('created')).toEqual([[service.id]])
})
