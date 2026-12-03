/** @fileoverview 空调工作流绑定页的权限和选用契约。 */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AcWorkflowBinding, AcWorkflowCandidate } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import * as hvac from '@/api/hvac'
import WorkflowBindingPanel from '@/pages/Hvac/ModelDetail/components/WorkflowBindingPanel.vue'
import { useAuthStore } from '@/stores/auth'

enableAutoUnmount(afterEach)
afterEach(() => vi.restoreAllMocks())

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

function setup(
  canWrite: boolean,
  available: AcWorkflowCandidate[] = [VERSION],
  current: AcWorkflowBinding[] = [],
) {
  const pinia = createPinia()
  setActivePinia(pinia)
  vi.spyOn(useAuthStore(), 'can').mockImplementation((codes) => {
    return canWrite || codes.every((code) => code.endsWith(':view'))
  })
  vi.spyOn(hvac, 'listAcWorkflowBindings').mockResolvedValue(current)
  vi.spyOn(hvac, 'listAcWorkflowCandidates').mockResolvedValue(available)
  const { kind, serial, model_version_id } = VERSION
  const binding = { kind, serial, model_version_id }
  const update = vi
    .spyOn(hvac, 'saveAcWorkflowBindings')
    .mockResolvedValue([binding])
  const panel = mount(WorkflowBindingPanel, {
    props: { modelId: 'room-model' },
    global: { plugins: [pinia], stubs: { RouterLink: true } },
  })
  return { panel, update, binding }
}

async function chooseVersion(panel: VueWrapper, value: string): Promise<void> {
  panel.getComponent(DtSelect).vm.$emit('update:modelValue', value)
  await flushPromises()
}

describe('空调工作流绑定', () => {
  it('可绑定版本沿用共享选择器，保留版本和适用范围', async () => {
    const { panel } = setup(true)
    await flushPromises()
    const field = panel.getComponent(DtSelect)
    expect(field.props('label')).toBe('可绑定版本')
    expect(field.props('options')).toEqual([
      { value: 'version-2', label: '单机开机 · v2 · 开机达标时间 · K09' },
    ])
  })

  it('把已发布的单机工作流固定到空调预测', async () => {
    const { panel, update, binding } = setup(true)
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

  it('从所选版本打开训练工作流并查看发布时冻结的误差', async () => {
    const { panel } = setup(true)
    await flushPromises()
    await chooseVersion(panel, VERSION.model_version_id)
    expect(
      panel.find('[to="/modeling/pipelines/scope-workflow"]').exists(),
    ).toBe(true)
    expect(panel.text()).toContain('平均绝对误差（MAE）0')
    expect(panel.text()).toContain('均方根误差（RMSE）2.5')
    expect(panel.text()).toContain('同一批留出事件')
  })

  it('没有冻结指标的版本保留工作流入口', async () => {
    const { panel } = setup(true, [
      { ...VERSION, evaluation_mae: null, evaluation_rmse: null },
    ])
    await flushPromises()
    await chooseVersion(panel, VERSION.model_version_id)
    expect(
      panel.find('[to="/modeling/pipelines/scope-workflow"]').exists(),
    ).toBe(true)
    expect(panel.text()).toContain('此版本没有记录回归误差')
  })

  it('只读账号可以打开面板', async () => {
    const { panel, update } = setup(false)
    await flushPromises()
    expect(panel.findComponent(DtSelect).exists()).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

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
      true,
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
