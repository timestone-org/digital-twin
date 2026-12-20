/** @fileoverview 部署编辑表单按当前记录回填，并将回填值作为干净基准。 */
import { DtInput, DtModal, DtNumberInput, DtSelect } from '@dt/ui'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as modeling from '@/api/modeling'
import DeploymentFormDialog from '@/pages/Modeling/Services/components/DeploymentFormDialog.vue'
import { deployment } from '@/testing/modelingTemplateFixtures'

const wrappers: VueWrapper[] = []
beforeEach(() => {
  vi.spyOn(modeling, 'getModelingVersion').mockImplementation((id) =>
    Promise.resolve({
      id,
      pipeline_id: 'p1',
      run_id: 'r1',
      version: 1,
      name: '当前模型',
      algo: 'linear_regression',
      task: 'regression',
      is_servable: true,
      serving_channel: 'json',
      unservable_reason: null,
      feature_keys: ['x'],
      target_key: 'y',
      created_by_name: null,
      created_at: '2026-11-04T00:00:00Z',
      signature: {},
      metrics: {},
      fingerprint: {},
      description: null,
    }),
  )
  vi.spyOn(modeling, 'listModelingVersions').mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })
})
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
})

/** 挂载部署编辑表单并记录实例以便清理。 */
function open() {
  const wrapper = mount(DeploymentFormDialog, {
    props: { deployment, isBusy: false },
    attachTo: document.body,
    global: { stubs: { Teleport: false } },
  })
  wrappers.push(wrapper)
  return wrapper
}

/**
 * 获取表单中的服务名称输入框。
 * @param wrapper 部署编辑表单组件包装器
 */
function nameInput(wrapper: VueWrapper) {
  const input = wrapper
    .findAllComponents(DtInput)
    .find((field) => field.props('label') === '服务名称')
  if (!input) throw new Error('缺少部署名称字段')
  return input.get('input')
}

/** 验证首次打开时正确回填部署配置且表单初始状态未修改。 */
it('首次打开时回填部署配置且表单尚未修改', () => {
  const wrapper = open()
  expect(nameInput(wrapper).element.value).toBe(deployment.name)
  expect(wrapper.findComponent(DtSelect).props('modelValue')).toBe(
    deployment.model_version_id,
  )
  expect(
    wrapper
      .findAllComponents(DtNumberInput)
      .map((field) => field.props('modelValue')),
  ).toEqual([deployment.max_rows_per_call, deployment.rate_limit_per_minute])
  expect(wrapper.findComponent(DtModal).props('dirty')).toBe(false)
})

/** 验证读取固定版本后允许保存当前部署配置并触发提交事件。 */
it('读取固定版本后允许保存当前部署配置', async () => {
  const wrapper = open()
  await flushPromises()
  expect(
    vi.mocked(modeling.getModelingVersion).mock.calls.map((args) => args[0]),
  ).toEqual([deployment.model_version_id])
  const save = new DOMWrapper(document.body)
    .findAll('button')
    .find((button) => button.text() === '保存')
  if (!save) throw new Error('没有保存按钮')
  expect(save.attributes('disabled')).toBeUndefined()
  await save.trigger('click')
  expect(wrapper.emitted('submit')).toHaveLength(1)
})

/** 验证切换部署记录后重新回填新配置并重置表单未修改状态。 */
it('切换部署后回填新配置并重建干净基准', async () => {
  const wrapper = open()
  await nameInput(wrapper).setValue('尚未保存的修改')
  expect(wrapper.findComponent(DtModal).props('dirty')).toBe(true)
  await wrapper.setProps({
    deployment: {
      ...deployment,
      id: 'another-deployment',
      code: 'another-model',
      name: '第二个部署',
      model_version_id: 'another-version',
      max_rows_per_call: 500,
      rate_limit_per_minute: 120,
    },
  })
  expect(nameInput(wrapper).element.value).toBe('第二个部署')
  expect(wrapper.findComponent(DtSelect).props('modelValue')).toBe(
    'another-version',
  )
  expect(
    wrapper
      .findAllComponents(DtNumberInput)
      .map((field) => field.props('modelValue')),
  ).toEqual([500, 120])
  expect(wrapper.findComponent(DtModal).props('dirty')).toBe(false)
})
