/** @fileoverview 模板选择仅属于新建弹窗，不进入独立模板管理页面。 */
import type { ModelingTemplate } from '@dt/contracts'
import {
  DtConfirmHost,
  DtInput,
  DtSegmented,
  useConfirm,
  useToast,
} from '@dt/ui'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as api from '@/api/modelingTemplates'
import PipelineFormDialog from '@/pages/Modeling/Pipelines/components/PipelineFormDialog.vue'
import WorkflowTemplateDialog from '@/pages/Modeling/Pipelines/components/WorkflowTemplateDialog.vue'
import TemplatePicker from '@/pages/Modeling/Pipelines/components/TemplatePicker.vue'
import { builtinTemplatePage } from '@/testing/modelingBuiltinTemplateFixtures'

const named: ModelingTemplate = {
  id: 'template-1',
  pipeline_id: 'source-1',
  code: 'energy',
  name: '冷机能耗',
  description: '既有建模配置',
  version: 2,
  node_count: 6,
  task: 'regression',
  is_enabled: true,
  created_by_name: '分析员',
  created_at: '2026-11-03T00:00:00Z',
  updated_at: '2026-11-03T00:00:00Z',
}

afterEach(() => {
  useConfirm().resolve(false)
  useToast().clear()
  vi.restoreAllMocks()
})
beforeEach(() => {
  vi.spyOn(api, 'listBuiltinTemplates').mockResolvedValue(builtinTemplatePage())
})

/** 验证无论是否关联来源工作流，命名模板均可选中并随创建提交。 */
it.each(['source-1', null])(
  '来源工作流为 %s 的命名模板可选择并随创建提交',
  async (pipelineId) => {
    const read = vi.spyOn(api, 'listTemplates').mockResolvedValue({
      items: [{ ...named, pipeline_id: pipelineId }],
      page: 1,
      size: 20,
      total: 1,
    })
    const draft = { id: null, code: 'new_energy', name: '', description: '' }
    const wrapper = mount(PipelineFormDialog, {
      props: { draft, isSaving: false },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    expect(wrapper.findComponent(WorkflowTemplateDialog).exists()).toBe(false)
    expect(read).not.toHaveBeenCalled()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '选择模板')
      ?.trigger('click')
    const chooser = wrapper.getComponent(WorkflowTemplateDialog)
    await flushPromises()
    chooser.getComponent(DtSegmented).vm.$emit('update:modelValue', 'saved')
    await flushPromises()
    await chooser
      .get('button[aria-label="选择模板 冷机能耗 v2"]')
      .trigger('click')
    await chooser
      .findAll('button')
      .find((button) => button.text() === '使用所选模板')
      ?.trigger('click')
    expect(wrapper.findComponent(WorkflowTemplateDialog).exists()).toBe(false)
    expect(wrapper.text()).toContain('冷机能耗 v2')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')?.[0]).toEqual([
      { ...draft, name: '冷机能耗 v2' },
      'saved:template-1',
    ])
    wrapper.unmount()
  },
)

/** 验证选择模板时保留用户已输入名称，取消选择时维持原起点。 */
it('选择模板保留用户输入的工作流名称，取消选择保留原起点', async () => {
  const wrapper = mount(PipelineFormDialog, {
    props: {
      draft: {
        id: null,
        code: 'new_energy',
        name: '我的工作流',
        description: '',
      },
      isSaving: false,
    },
    global: { stubs: { teleport: true } },
  })
  await flushPromises()
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '选择模板')
    ?.trigger('click')
  const chooser = wrapper.getComponent(WorkflowTemplateDialog)
  await flushPromises()
  chooser
    .getComponent(TemplatePicker)
    .vm.$emit('update:modelValue', 'device_anomaly')
  await flushPromises()
  chooser.vm.$emit('close')
  await flushPromises()
  expect(wrapper.text()).toContain('回归预测')
  expect(
    wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '工作流名称')
      ?.props('modelValue'),
  ).toBe('我的工作流')
  wrapper.unmount()
})

/** 验证确认气泡位于选择弹窗内，删除当前已选模板会同步清空选择。 */
it('确认气泡位于选择弹窗内，删除正在使用的模板会清空两个弹窗的选择', async () => {
  vi.spyOn(api, 'listTemplates').mockResolvedValue({
    items: [named],
    page: 1,
    size: 20,
    total: 1,
  })
  const wrapper = mount(PipelineFormDialog, {
    props: {
      draft: { id: null, code: 'new_energy', name: '原名称', description: '' },
      isSaving: false,
      canManage: true,
    },
    attachTo: document.body,
  })
  const confirmHost = mount(DtConfirmHost, { attachTo: document.body })
  const body = new DOMWrapper(document.body)
  const choose = 'button[aria-label="选择模板 冷机能耗 v2"]'
  const picker = '[role="dialog"][aria-label="选择工作流模板"]'
  /** 点击选择模板按钮并等待模板选择弹窗渲染完成。 */
  const openPicker = async () => {
    await body
      .findAll('button')
      .find((button) => button.text() === '选择模板')
      ?.trigger('click')
    await flushPromises()
  }
  await openPicker()
  expect(body.find('button[aria-label^="删除模板"]').exists()).toBe(false)
  wrapper
    .getComponent(WorkflowTemplateDialog)
    .getComponent(DtSegmented)
    .vm.$emit('update:modelValue', 'saved')
  await flushPromises()
  await body.get(choose).trigger('click')
  await body
    .get(picker)
    .findAll('button')
    .find((button) => button.text() === '使用所选模板')
    ?.trigger('click')
  await flushPromises()
  const remove = vi.spyOn(api, 'deleteTemplate').mockResolvedValue()
  vi.mocked(api.listTemplates).mockResolvedValueOnce({
    items: [named],
    page: 1,
    size: 20,
    total: 1,
  })
  vi.mocked(api.listTemplates).mockResolvedValueOnce({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })
  await openPicker()
  await body.get('button[aria-label="删除模板 冷机能耗 v2"]').trigger('click')
  await flushPromises()
  const bubble = body.get(picker).get('.dt-confirm-bubble')
  expect(bubble.text()).toContain('冷机能耗 v2')
  await bubble
    .findAll('button')
    .find((button) => button.text() === '删除')
    ?.trigger('click')
  await flushPromises()
  expect(remove).toHaveBeenCalledOnce()
  expect(body.get(picker).text()).toContain('还没有已保存模板')
  expect(
    body
      .get(picker)
      .findAll('button')
      .find((button) => button.text() === '使用所选模板')
      ?.attributes('disabled'),
  ).toBeDefined()
  wrapper.getComponent(WorkflowTemplateDialog).vm.$emit('close')
  await flushPromises()
  expect(body.text()).not.toContain('冷机能耗 v2')
  expect(
    body
      .get('button[type="submit"][form="pipeline-details"]')
      .attributes('disabled'),
  ).toBeDefined()
  expect(
    document.querySelector<HTMLInputElement>(
      'input[placeholder="例如：1 号冷机能耗预测"]',
    )?.value,
  ).toBe('原名称')
  confirmHost.unmount()
  wrapper.unmount()
})
