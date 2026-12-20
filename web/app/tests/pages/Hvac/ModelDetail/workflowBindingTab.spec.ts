/** @fileoverview 空调工作流绑定页的权限和选用契约。 */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AcWorkflowBinding, AcWorkflowCandidate } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import * as hvac from '@/api/hvac'
import WorkflowBindingPanel from '@/pages/Hvac/ModelDetail/components/WorkflowBindingPanel.vue'
import { model } from '@/testing/modelFixtures'
import { useAuthStore } from '@/stores/auth'

enableAutoUnmount(afterEach)
afterEach(() => vi.restoreAllMocks())

const READ_PERMISSIONS = ['ac:view', 'modeling:view'] // 只读查看权限集合
const WRITE_PERMISSIONS = [...READ_PERMISSIONS, 'ac:manage', 'modeling:publish'] // 读写与发布权限集合

// 默认单机开机候选工作流版本夹具
const VERSION: AcWorkflowCandidate = {
  kind: 'hvac_startup',
  serial: 'K09',
  model_version_id: 'version-2',
  pipeline_id: 'scope-workflow',
  evaluation_mae: 0,
  evaluation_rmse: 2.5,
  name: '单机开机',
  version: 2,
}

/**
 * 按指定权限与候选绑定数据挂载工作流绑定面板。
 * @param permissions 当前账号拥有的权限码集合
 * @param available 可绑定的候选版本列表
 * @param current 当前已保存的绑定列表
 */
function setup(
  permissions: readonly string[],
  available: AcWorkflowCandidate[] = [VERSION],
  current: AcWorkflowBinding[] = [],
) {
  const pinia = createPinia()
  setActivePinia(pinia)
  vi.spyOn(useAuthStore(), 'can').mockImplementation((codes) => {
    return codes.every((code) => permissions.includes(code))
  })
  vi.spyOn(hvac, 'listAcWorkflowBindings').mockResolvedValue(current)
  vi.spyOn(hvac, 'listAcWorkflowCandidates').mockResolvedValue(available)
  const { kind, serial, model_version_id } = VERSION
  const binding = { kind, serial, model_version_id }
  const update = vi
    .spyOn(hvac, 'saveAcWorkflowBindings')
    .mockResolvedValue([binding])
  const router = createRouter({
    history: createMemoryHistory('/ai'),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  const panel = mount(WorkflowBindingPanel, {
    props: { modelId: 'room-model' },
    global: { plugins: [pinia, router] },
  })
  return { panel, update, binding }
}

/**
 * 在候选选择器中选中指定版本标识。
 * @param panel 已挂载的绑定面板包装器
 * @param value 目标版本标识
 */
async function chooseVersion(panel: VueWrapper, value: string): Promise<void> {
  panel.getComponent(DtSelect).vm.$emit('update:modelValue', value)
  await flushPromises()
}

/** 空调工作流绑定交互与权限契约测试。 */
describe('空调工作流绑定', () => {
  /** 验证区分失配专用版本与可用房间版本并保留工作流入口。 */
  it('区分已绑定但失配的专用版本与仍适用的房间版本，并保留重训入口', async () => {
    const { panel } = setup(
      WRITE_PERMISSIONS,
      [],
      [
        {
          kind: VERSION.kind,
          serial: VERSION.serial,
          model_version_id: 'old',
          assessment: {
            is_eligible: false,
            reason: '达标范围已变化，请按当前配置重新训练',
            name: '原开机模型',
            version: 2,
            pipeline_id: 'old-pipeline',
          },
        },
        {
          kind: VERSION.kind,
          serial: null,
          model_version_id: 'room',
          assessment: { is_eligible: true, name: '房间通用', version: 3 },
        },
      ],
    )
    await panel.setProps({ model: model({ serving_sets: [['K09']] }) })
    await flushPromises()
    expect(panel.text()).toContain('原开机模型 · v2')
    expect(panel.text()).toContain('当前不可用')
    expect(panel.text()).toContain('达标范围已变化')
    expect(panel.text()).toContain('房间工作流 · 房间通用 · v3')
    expect(
      panel.get('a[href="/ai/modeling/pipelines/old-pipeline"]').text(),
    ).toContain('打开工作流')
  })

  /** 验证候选版本列表保留版本与适用范围展示信息。 */
  it('可绑定版本沿用共享选择器，保留版本和适用范围', async () => {
    const { panel } = setup(WRITE_PERMISSIONS)
    await flushPromises()
    const field = panel.getComponent(DtSelect)
    expect(field.props('label')).toBe('可绑定版本')
    expect(field.props('options')).toEqual([
      { value: 'version-2', label: '单机开机 · v2 · 开机达标时间 · K09' },
    ])
  })

  /** 验证可将已发布的单机工作流版本保存绑定到模型。 */
  it('把已发布的单机工作流固定到空调预测', async () => {
    const { panel, update, binding } = setup(WRITE_PERMISSIONS)
    await flushPromises()
    await chooseVersion(panel, 'version-2')
    const actions = panel.findAll('button')
    await actions.find((item) => item.text() === '选用')?.trigger('click')
    await actions.find((item) => item.text() === '保存绑定')?.trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('room-model', { bindings: [binding] })
    expect(panel.text()).toContain('工作流绑定已保存')
    expect(panel.text()).toContain('K09')
  })

  /** 验证选中版本后可跳转训练工作流并展示冻结回归误差。 */
  it('从所选版本打开训练工作流并查看发布时冻结的误差', async () => {
    const { panel } = setup(WRITE_PERMISSIONS)
    await flushPromises()
    await chooseVersion(panel, VERSION.model_version_id)
    expect(
      panel.find('a[href="/ai/modeling/pipelines/scope-workflow"]').exists(),
    ).toBe(true)
    expect(panel.text()).toContain('平均绝对误差（MAE）0')
    expect(panel.text()).toContain('均方根误差（RMSE）2.5')
    expect(panel.text()).toContain('同一批留出事件')
  })

  /** 验证缺少冻结误差指标的版本仍保留工作流入口。 */
  it('没有冻结指标的版本保留工作流入口', async () => {
    const { panel } = setup(WRITE_PERMISSIONS, [
      { ...VERSION, evaluation_mae: null, evaluation_rmse: null },
    ])
    await flushPromises()
    await chooseVersion(panel, VERSION.model_version_id)
    expect(
      panel.find('a[href="/ai/modeling/pipelines/scope-workflow"]').exists(),
    ).toBe(true)
    expect(panel.text()).toContain('此版本没有记录回归误差')
  })

  /** 验证建模查看权限可进入空调预测工作流目录。 */
  it('建模查看账号可以从绑定页进入空调预测工作流目录', async () => {
    const { panel } = setup(READ_PERMISSIONS)
    await flushPromises()
    const link = panel.get('a[href="/ai/modeling/pipelines?folder=hvac"]')
    expect(link.text()).toBe('打开空调预测工作流')
  })

  /** 验证仅空调查看权限时隐藏工作流入口且不请求候选版本。 */
  it('只有空调查看权限时隐藏工作流入口并跳过候选版本读取', async () => {
    const { panel } = setup(['ac:view'])
    await flushPromises()
    expect(panel.text()).not.toContain('打开空调预测工作流')
    expect(
      panel.find('a[href="/ai/modeling/pipelines?folder=hvac"]').exists(),
    ).toBe(false)
    expect(hvac.listAcWorkflowCandidates).not.toHaveBeenCalled()
  })

  /** 验证只读账号可查看面板但不可编辑绑定。 */
  it('只读账号可以打开面板', async () => {
    const { panel, update } = setup(READ_PERMISSIONS)
    await flushPromises()
    expect(panel.findComponent(DtSelect).exists()).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  /** 验证为运行组合选用版本时保留已有房间缺省绑定。 */
  it('为组合选用版本时保留房间缺省版本', async () => {
    const fallback = {
      kind: VERSION.kind,
      serial: null,
      model_version_id: 'room-version',
    }
    const combination = {
      kind: VERSION.kind,
      serial: null,
      running_set: ['K09', 'K10'],
      model_version_id: 'combination-version',
    }
    const { panel, update } = setup(
      WRITE_PERMISSIONS,
      [{ ...VERSION, ...combination, name: '双机开机', version: 3 }],
      [fallback],
    )
    await flushPromises()
    await chooseVersion(panel, combination.model_version_id)
    await panel
      .findAll('button')
      .find((item) => item.text() === '选用')
      ?.trigger('click')
    expect(panel.text()).toContain('K09 + K10')
    await panel
      .findAll('button')
      .find((item) => item.text() === '保存绑定')
      ?.trigger('click')
    expect(update).toHaveBeenCalledWith('room-model', {
      bindings: [fallback, combination],
    })
  })
})

/** 验证仅关机模型仅可选用关机版本并保留完整运行组合。 */
it('仅关机可选择同房间的关机版本且保留完整组合', async () => {
  const loss: AcWorkflowCandidate = {
    ...VERSION,
    kind: 'hvac_shutdown_loss',
    serial: null,
    running_set: ['K09', 'K10'],
    model_version_id: 'loss-version',
    name: '首次失标',
  }
  const { panel, update } = setup(WRITE_PERMISSIONS, [VERSION, loss])
  await panel.setProps({
    model: model({ prediction_mode: 'shutdown', serving_sets: [] }),
  })
  await flushPromises()
  expect(panel.getComponent(DtSelect).props('options')).toEqual([
    expect.objectContaining({ value: 'loss-version' }),
  ])
  expect(panel.text()).not.toContain('服务组合与开机工作流')
  await chooseVersion(panel, 'loss-version')
  const buttons = panel.findAll('button')
  await buttons.find((button) => button.text() === '选用')?.trigger('click')
  await buttons.find((button) => button.text() === '保存绑定')?.trigger('click')
  expect(update).toHaveBeenCalledWith('room-model', {
    bindings: [
      {
        kind: 'hvac_shutdown_loss',
        model_version_id: 'loss-version',
        serial: null,
        running_set: ['K09', 'K10'],
      },
    ],
  })
})
