/** @fileoverview 模型页面的完整配置、发布部署、权限和失败反馈。 */
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as ui from '@dt/ui'
import * as api from '@/api/modelingTemplates'
import * as client from '@/api/client'
import * as modeling from '@/api/modeling'
import * as hierarchy from '@/api/hierarchy'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import type * as VueRouter from 'vue-router'
import { WORKSPACE_KEY, WORKSPACE_PAGE_KEY } from '@/features/workspace/context'
import { WorkspaceTabs } from '@/features/workspace/workspaceTabs'
import SharedConfigForm from '@/features/modeling-config/components/ConfigForm.vue'
import InstancePage from '@/pages/Modeling/Instance/index.vue'
import DeployDialog from '@/pages/Modeling/Instance/components/DeployModelDialog.vue'
import { useAuthStore } from '@/stores/auth'
import {
  configuration,
  deployment,
  run,
  version,
  versionSummary,
} from '@/testing/modelingTemplateFixtures'

vi.mock('vue-router', () => ({
  useRoute: () => ({
    params: { instanceId: configuration.instance?.id },
    path: '/modeling/instances/i1',
    query: {},
  }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn(),
  RouterLink: { template: '<a><slot /></a>' },
}))
const wrappers: VueWrapper[] = []

/** 校验配置校验失败时展示具体节点和字段错误原因。 */
it('配置校验失败展示具体节点和字段原因', async () => {
  vi.mocked(api.configureInstance).mockRejectedValue(
    new client.BizError(41403, '请修正参数', 400, 'test-trace', [
      {
        field: 'configuration.nodes.split',
        code: 'graph_invalid',
        message: '测试比例必须小于 1',
      },
    ]),
  )
  const wrapper = await openPage()
  await button(wrapper, '完整 JSON').trigger('click')
  const changed = structuredClone(configuration.configuration)
  if (!changed.nodes['split']) throw new Error('缺少切分节点')
  changed.nodes['split']['test_ratio'] = 0.4
  await wrapper.get('textarea[rows="18"]').setValue(JSON.stringify(changed))
  await button(wrapper, '保存全部配置').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('测试比例必须小于 1')
  expect(wrapper.text()).toContain('split')
})

beforeEach(() => {
  vi.mocked(onBeforeRouteLeave).mockClear()
  vi.mocked(onBeforeRouteUpdate).mockClear()
  setActivePinia(createPinia())
  vi.spyOn(hierarchy, 'capabilities').mockResolvedValue({
    is_enabled: false,
    history_limit: 10,
    max_edges: 10,
    max_nodes: 10,
  })
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
  const confirmation = ui.useConfirm()
  vi.spyOn(ui, 'useConfirm').mockReturnValue({
    ...confirmation,
    ask: vi.fn().mockResolvedValue(true),
  })
  vi.spyOn(api, 'getInstanceConfiguration').mockResolvedValue(
    structuredClone(configuration),
  )
  if (!configuration.instance) throw new Error('缺少实例夹具')
  vi.spyOn(api, 'getInstance').mockResolvedValue(configuration.instance)
  vi.spyOn(api, 'configureInstance').mockResolvedValue(configuration.instance)
  vi.spyOn(api, 'trainInstance').mockResolvedValue({
    ...run,
    status: 'pending',
    nodes: [],
    started_at: null,
    finished_at: null,
    duration_ms: null,
  })
  vi.spyOn(modeling, 'listModelingRuns').mockResolvedValue({
    items: configuration.instance.latest_run
      ? [configuration.instance.latest_run]
      : [],
    page: 1,
    size: 20,
    total: 1,
  })
  vi.spyOn(modeling, 'listModelingVersions').mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })
  vi.spyOn(modeling, 'publishModelingVersion').mockResolvedValue(version)
  vi.spyOn(api, 'deployInstance').mockResolvedValue(deployment)
})
afterEach(() => {
  for (const wrapper of wrappers) wrapper.unmount()
  wrappers.length = 0
  vi.restoreAllMocks()
})

/**
 * 挂载模型实例详情页并等待初始化请求完成。
 * @param workspace 可选的工作区页签上下文
 */
async function openPage(workspace?: WorkspaceTabs): Promise<VueWrapper> {
  const wrapper = mount(InstancePage, {
    global: {
      stubs: { teleport: true },
      provide: workspace
        ? {
            [WORKSPACE_KEY]: workspace,
            [WORKSPACE_PAGE_KEY]: {
              key: workspace.activeKey.value,
              active: ref(true),
              cached: false,
            },
          }
        : {},
    },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}
/**
 * 按精确文案查找组件内的按钮。
 * @param wrapper 组件包装器
 * @param text 目标按钮文案
 */
function button(wrapper: VueWrapper, text: string) {
  const found = wrapper
    .findAll('button')
    .find((item) => item.text().trim() === text)
  if (!found) throw new Error(`没有按钮：${text}`)
  return found
}

/**
 * 判断配置表单组件是否包含指定字段键。
 * @param form 配置表单组件包装器
 * @param key 目标字段键名
 */
function formHasField(form: VueWrapper, key: string): boolean {
  const fields: unknown = Reflect.get(form.props(), 'fields')
  return (
    Array.isArray(fields) &&
    fields.some(
      (field: unknown) =>
        typeof field === 'object' &&
        field !== null &&
        Reflect.get(field, 'key') === key,
    )
  )
}

/** 校验只读账号可查看配置但不可执行保存、训练或部署。 */
it('只读账号可以检查配置而不能保存、训练或部署', async () => {
  vi.mocked(useAuthStore().can).mockReturnValue(false)
  const wrapper = await openPage()
  expect(wrapper.text()).toContain(configuration.instance?.name)
  expect(
    wrapper.findAll('button').some((item) => item.text().trim() === '开始训练'),
  ).toBe(false)
  expect(
    wrapper
      .findAll('button')
      .some((item) => item.text().trim() === '基于此配置优化'),
  ).toBe(false)
  expect(
    wrapper
      .findAll('button')
      .some((item) => item.text().trim() === '保存全部配置'),
  ).toBe(false)
  expect(wrapper.text()).not.toContain('优化流水线结构')
  expect(
    wrapper
      .findAll('input')
      .some((item) => item.attributes('disabled') !== undefined),
  ).toBe(true)
})

/** 校验可基于已保存的流水线快照打开结构优化弹窗。 */
it('模型可从保存的流水线快照开始优化结构', async () => {
  const wrapper = await openPage()
  expect(
    button(wrapper, '优化流水线结构').attributes('disabled'),
  ).toBeUndefined()
  await button(wrapper, '优化流水线结构').trigger('click')
  expect(wrapper.text()).toContain('创建独立的流水线设计')
})

/** 校验存在未保存或无效参数时禁用结构优化入口。 */
it('未保存的模型参数不能被结构优化入口遗漏', async () => {
  const wrapper = await openPage()
  await button(wrapper, '完整 JSON').trigger('click')
  await wrapper.get('textarea[rows="18"]').setValue('{')
  expect(button(wrapper, '优化流水线结构').attributes('disabled')).toBeDefined()
})

/** 校验完整 JSON 编辑提交时携带当前快照修订号。 */
it('完整 JSON 可以修改全部参数并提交同一快照的修订号', async () => {
  const wrapper = await openPage()
  await button(wrapper, '完整 JSON').trigger('click')
  const changed = structuredClone(configuration.configuration)
  if (!changed.nodes['source']) throw new Error('缺少数据源')
  changed.nodes['source']['row_limit'] = 256
  await wrapper.get('textarea[rows="18"]').setValue(JSON.stringify(changed))
  expect(button(wrapper, '开始训练').attributes('disabled')).toBeDefined()
  await button(wrapper, '保存全部配置').trigger('click')
  await flushPromises()
  expect(api.configureInstance).toHaveBeenCalledWith(
    configuration.instance?.id,
    {
      expected_revision: configuration.instance?.revision,
      configuration: changed,
      name: configuration.instance?.name,
      description: configuration.instance?.description,
    },
  )
})

/** 校验无效 JSON 阻止保存且重新加载会丢弃未完成草稿。 */
it('无效 JSON 不能保存，确认重新加载会丢弃同值配置的未完成草稿', async () => {
  const wrapper = await openPage()
  await button(wrapper, '完整 JSON').trigger('click')
  await wrapper.get('textarea[rows="18"]').setValue('{"nodes":')
  expect(wrapper.text()).toContain('JSON 格式不完整')
  expect(button(wrapper, '保存全部配置').attributes('disabled')).toBeDefined()
  await button(wrapper, '重新加载').trigger('click')
  await flushPromises()
  expect(wrapper.text()).not.toContain('JSON 格式不完整')
  expect(
    wrapper
      .findAllComponents(SharedConfigForm)
      .find((form) => formHasField(form, 'table_code'))
      ?.props('config'),
  ).toEqual(configuration.configuration.nodes['source'])
  expect(button(wrapper, '开始训练').attributes('disabled')).toBeUndefined()
})

/** 校验可查看配置 Schema 并在参数表单中切换算子。 */
it('配置 Schema 可阅读，并能在表单中切换算子', async () => {
  const wrapper = await openPage()
  await button(wrapper, '配置 Schema').trigger('click')
  expect(
    wrapper.get<HTMLTextAreaElement>('textarea[rows="18"]').element.value,
  ).toContain('additionalProperties')
  await button(wrapper, '参数表单').trigger('click')
  await button(wrapper, '线性回归').trigger('click')
  expect(wrapper.text()).toContain('拟合截距')
})

/** 校验训练与发布版本使用当前模型及对应的成功运行记录。 */
it('训练与发布版本使用当前模型和明确的成功运行', async () => {
  const wrapper = await openPage()
  await button(wrapper, '开始训练').trigger('click')
  await flushPromises()
  expect(api.trainInstance).toHaveBeenCalledWith(configuration.instance?.id)
  await button(wrapper, '发布版本').trigger('click')
  await flushPromises()
  expect(modeling.publishModelingVersion).toHaveBeenCalledWith({
    run_id: run.id,
    name: configuration.instance?.name,
    description: configuration.instance?.description,
  })
})

/** 校验加载和写入失败时展示唯一且可重试的错误反馈。 */
it('加载与写入失败给出可重试反馈', async () => {
  vi.mocked(api.getInstanceConfiguration).mockRejectedValueOnce(
    new Error('offline'),
  )
  const wrapper = await openPage()
  expect(wrapper.text()).toContain('请求失败')
  expect(wrapper.text().split('请求失败').length - 1).toBe(1)
  await button(wrapper, '重试').trigger('click')
  await flushPromises()
  vi.mocked(api.trainInstance).mockRejectedValueOnce(new Error('offline'))
  await button(wrapper, '开始训练').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('请求失败')
})

/** 校验部署完成后指引使用用户 APIKey 且不自动签发部署密钥。 */
it('部署完成即可使用用户 APIKey，无需签发部署密钥', async () => {
  const requestSpy = vi.spyOn(client, 'request')
  const requestDataSpy = vi.spyOn(client, 'requestData')
  const wrapper = mount(DeployDialog, {
    props: { instanceId: versionSummary.pipeline_id, version: versionSummary },
    global: { stubs: { teleport: true } },
  })
  wrappers.push(wrapper)
  await wrapper.findAll('input')[1]?.setValue('local-service')
  await button(wrapper, '部署模型').trigger('click')
  await flushPromises()
  expect(api.deployInstance).toHaveBeenCalledTimes(1)
  expect(
    [...requestSpy.mock.calls, ...requestDataSpy.mock.calls].some(([path]) =>
      path.includes('/api-keys'),
    ),
  ).toBe(false)
  expect(wrapper.text()).toContain('用户 APIKey')
  expect(wrapper.text()).not.toContain('调用密钥（仅显示一次）')
  expect(wrapper.text()).toContain('模型已部署')
  await button(wrapper, '完成').trigger('click')
  expect(wrapper.emitted('close')).toHaveLength(1)
})

/** 校验服务编码格式非法时立即提示原因并禁用提交。 */
it('服务编码写法不对时当场说明，不只是把按钮置灰', async () => {
  const wrapper = mount(DeployDialog, {
    props: { instanceId: versionSummary.pipeline_id, version: versionSummary },
    global: { stubs: { teleport: true } },
  })
  wrappers.push(wrapper)
  await wrapper.findAll('input')[1]?.setValue('Local_Service')

  expect(wrapper.text()).toContain('小写字母、数字或连字符')
  expect(button(wrapper, '部署模型').attributes('disabled')).toBeDefined()
})

/** 校验部署进行中阻止关闭弹窗与切换模型以保留部署结果。 */
it('部署进行中 X 关闭不会丢掉部署结果', async () => {
  let finish: ((value: typeof deployment) => void) | undefined
  vi.mocked(api.deployInstance).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const wrapper = mount(DeployDialog, {
    props: { instanceId: versionSummary.pipeline_id, version: versionSummary },
    global: { stubs: { teleport: true } },
  })
  wrappers.push(wrapper)
  await wrapper.findAll('input')[1]?.setValue('local-service')
  await button(wrapper, '部署模型').trigger('click')
  const update = vi.mocked(onBeforeRouteUpdate).mock.calls.at(-1)?.[0]
  if (!update) throw new Error('部署缺少切换模型保护')
  expect(
    await update(navigationTarget('i2'), navigationTarget('i1'), vi.fn()),
  ).toBe(false)
  await wrapper.get('button[aria-label="关闭"]').trigger('click')
  expect(wrapper.emitted('close')).toBeUndefined()
  if (!finish) throw new Error('部署请求未提交')
  finish(deployment)
  await flushPromises()
  expect(wrapper.text()).toContain('模型已部署')
})

/** 校验参数表单各类型输入均汇总至同一完整配置提交。 */
it('参数表单的文字、数字、枚举与开关都进入同一完整配置', async () => {
  const wrapper = await openPage()
  await textInput(wrapper, '模型名称').setValue('重新命名的模型')
  await textInput(wrapper, '模型说明').setValue('输入输出已核对')
  const forms = wrapper.findAllComponents(SharedConfigForm)
  const sourceForm = forms.find((form) => formHasField(form, 'table_code'))
  const modelForm = forms.find((form) => formHasField(form, 'use_intercept'))
  if (!sourceForm || !modelForm) throw new Error('缺少参数表单')
  sourceForm.vm.$emit('change', 'since', '-7d')
  sourceForm
    .findAllComponents(ui.DtNumberInput)
    .find((field) => field.props('label') === '行数上限')
    ?.vm.$emit('update:modelValue', 512)
  sourceForm
    .findAllComponents(ui.DtSelect)
    .find((field) => field.props('label') === '行来源')
    ?.vm.$emit('update:modelValue', 'all')
  modelForm.getComponent(ui.DtSwitch).vm.$emit('update:modelValue', false)
  await flushPromises()
  await button(wrapper, '保存全部配置').trigger('click')
  await flushPromises()
  expect(api.configureInstance).toHaveBeenCalledWith(
    configuration.instance?.id,
    expect.objectContaining({
      name: '重新命名的模型',
      description: '输入输出已核对',
      configuration: expect.objectContaining({
        nodes: expect.objectContaining({
          source: expect.objectContaining({
            since: '-7d',
            row_limit: 512,
            row_source: 'all',
          }),
          model: expect.objectContaining({ use_intercept: false }),
        }),
      }),
    }),
  )
})

/** 校验从版本列表完成部署并关闭弹窗后保持页面状态。 */
it('从版本列表部署并关闭结果后保留页面状态', async () => {
  vi.mocked(modeling.listModelingVersions).mockResolvedValue({
    items: [versionSummary],
    page: 1,
    size: 20,
    total: 1,
  })
  const wrapper = await openPage()
  await button(wrapper, '刷新状态').trigger('click')
  await flushPromises()
  const cardToggles = wrapper.findAll('[aria-label="卡片视图"]')
  for (const toggle of cardToggles) await toggle.trigger('click')
  await button(wrapper, '部署').trigger('click')
  await flushPromises()
  const dialog = wrapper.findComponent(DeployDialog)
  await textInput(dialog, '服务名称').setValue('新的模型服务')
  await textInput(dialog, '服务编码').setValue('ui-model-service')
  dialog
    .findAllComponents(ui.DtNumberInput)
    .find((field) => field.props('label') === '单次最大行数')
    ?.vm.$emit('update:modelValue', 100)
  dialog
    .findAllComponents(ui.DtNumberInput)
    .find((field) => field.props('label') === '每分钟调用次数')
    ?.vm.$emit('update:modelValue', 120)
  await button(wrapper, '部署模型').trigger('click')
  await flushPromises()
  expect(api.deployInstance).toHaveBeenCalledWith(configuration.instance?.id, {
    code: 'ui-model-service',
    name: '新的模型服务',
    model_version_id: version.id,
    max_rows_per_call: 100,
    rate_limit_per_minute: 120,
  })
  expect(wrapper.text()).toContain('模型已部署')
  await button(wrapper, '完成').trigger('click')
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
})

/** 校验训练进行中可请求取消且锁定参数与优化入口。 */
it('在途训练可请求取消，配置加载失败可显式重试', async () => {
  if (!configuration.instance?.latest_run) throw new Error('缺少运行夹具')
  const model = {
    ...configuration.instance,
    latest_run: {
      ...configuration.instance.latest_run,
      status: 'running' as const,
    },
  }
  vi.mocked(api.getInstance).mockResolvedValue(model)
  const cancel = vi
    .spyOn(modeling, 'cancelModelingRun')
    .mockResolvedValue({ ...run, status: 'cancelling' })
  const wrapper = await openPage()
  await button(wrapper, '取消训练').trigger('click')
  await flushPromises()
  expect(cancel).toHaveBeenCalledWith(run.id)
  expect(wrapper.text()).toContain('训练进行中，参数暂时锁定')
  expect(button(wrapper, '基于此配置优化').attributes('disabled')).toBeDefined()
})

/** 校验实例详情页以危险态标签突出最近一次训练失败。 */
it('实例详情强调最近一次训练失败', async () => {
  if (!configuration.instance) throw new Error('缺少实例夹具')
  vi.mocked(api.getInstance).mockResolvedValue({
    ...configuration.instance,
    latest_run: { ...run, status: 'failed' },
  })
  const wrapper = await openPage()
  const status = wrapper
    .findAllComponents(ui.DtTag)
    .find((tag) => tag.text() === '训练失败')
  expect(status?.props('intent')).toBe('danger')
})

/**
 * 按标签文案查找输入框元素。
 * @param wrapper 组件包装器
 * @param label 输入框标签文案
 */
function textInput(wrapper: VueWrapper, label: string) {
  const field = wrapper
    .findAllComponents(ui.DtInput)
    .find((item) => item.props('label') === label)
  if (!field) throw new Error(`没有输入框：${label}`)
  return field.get('input')
}

/** 校验离开页面后完成的训练请求不会再次刷新页面数据。 */
it('离开页面后完成的训练提交不会再次请求该页面数据', async () => {
  let finish: ((value: typeof run) => void) | undefined
  vi.mocked(api.trainInstance).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const wrapper = await openPage()
  await button(wrapper, '开始训练').trigger('click')
  const reads = vi.mocked(api.getInstance).mock.calls.length
  wrapper.unmount()
  if (!finish) throw new Error('训练未提交')
  finish(run)
  await flushPromises()
  expect(api.getInstance).toHaveBeenCalledTimes(reads)
})

/** 校验部署失败后保留表单并允许修正后重新提交。 */
it('部署失败保留表单并允许修正后重试，不请求额外密钥', async () => {
  const requestSpy = vi.spyOn(client, 'request')
  const requestDataSpy = vi.spyOn(client, 'requestData')
  vi.mocked(api.deployInstance).mockRejectedValueOnce(
    new client.BizError(41418, '服务编码已存在', 409, 'test-trace'),
  )
  const wrapper = mount(DeployDialog, {
    props: { instanceId: versionSummary.pipeline_id, version: versionSummary },
    global: { stubs: { teleport: true } },
  })
  wrappers.push(wrapper)
  await wrapper.findAll('input')[1]?.setValue('account-service')
  await button(wrapper, '部署模型').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('服务编码已存在')
  expect(wrapper.findAll('input')[1]?.element.value).toBe('account-service')
  await wrapper.findAll('input')[1]?.setValue('account-service-new')
  await button(wrapper, '部署模型').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('模型已部署')
  expect(
    [...requestSpy.mock.calls, ...requestDataSpy.mock.calls].some(([path]) =>
      path.includes('/api-keys'),
    ),
  ).toBe(false)
})

/** 校验历史训练配置载入草稿后按当前修订号保存。 */
it('历史训练配置先载入草稿，检查优化后按当前修订号保存', async () => {
  const historical = structuredClone(configuration)
  if (!historical.configuration.nodes['source']) throw new Error('缺少数据源')
  historical.configuration.nodes['source']['row_limit'] = 256
  if (!historical.instance) throw new Error('缺少实例')
  historical.instance.revision = 99
  vi.mocked(api.getInstanceConfiguration).mockImplementation(
    (_id, _signal, runId) =>
      Promise.resolve(structuredClone(runId ? historical : configuration)),
  )
  const wrapper = await openPage()
  await button(wrapper, '基于此配置优化').trigger('click')
  await flushPromises()
  expect(api.getInstanceConfiguration).toHaveBeenCalledWith(
    configuration.instance?.id,
    expect.any(AbortSignal),
    run.id,
  )
  expect(api.configureInstance).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('已载入历史训练配置')
  expect(button(wrapper, '开始训练').attributes('disabled')).toBeDefined()
  await button(wrapper, '完整 JSON').trigger('click')
  expect(
    wrapper.get<HTMLTextAreaElement>('textarea[rows="18"]').element.value,
  ).toContain('256')
  await button(wrapper, '保存全部配置').trigger('click')
  await flushPromises()
  expect(api.configureInstance).toHaveBeenCalledWith(
    configuration.instance?.id,
    expect.objectContaining({
      expected_revision: configuration.instance?.revision,
      configuration: historical.configuration,
    }),
  )
  expect(wrapper.text()).not.toContain('已载入历史训练配置')
})

/** 校验取消载入历史配置时保留当前未保存草稿。 */
it('取消载入历史配置时保留未保存草稿', async () => {
  const wrapper = await openPage()
  await button(wrapper, '完整 JSON').trigger('click')
  const changed = structuredClone(configuration.configuration)
  if (!changed.nodes['source']) throw new Error('缺少数据源')
  changed.nodes['source']['row_limit'] = 512
  await wrapper.get('textarea[rows="18"]').setValue(JSON.stringify(changed))
  vi.mocked(ui.useConfirm().ask).mockResolvedValue(false)
  const count = vi.mocked(api.getInstanceConfiguration).mock.calls.length
  await button(wrapper, '基于此配置优化').trigger('click')
  await flushPromises()
  expect(api.getInstanceConfiguration).toHaveBeenCalledTimes(count)
  expect(
    wrapper.get<HTMLTextAreaElement>('textarea[rows="18"]').element.value,
  ).toContain('512')
})

/** 校验切换模型或离开页面时均拦截未保存的配置草稿。 */
it('切换模型参数与离开页面都保护未保存的配置', async () => {
  const wrapper = await openPage()
  await button(wrapper, '完整 JSON').trigger('click')
  await wrapper.get('textarea[rows="18"]').setValue('{"nodes":{}}')
  vi.mocked(ui.useConfirm().ask).mockResolvedValue(false)
  const guards = vi
    .mocked(onBeforeRouteLeave)
    .mock.calls.map(([guard]) => guard)
  const updates = vi
    .mocked(onBeforeRouteUpdate)
    .mock.calls.map(([guard]) => guard)
  if (guards.length === 0 || updates.length === 0)
    throw new Error('缺少导航草稿保护')
  const current = navigationTarget(configuration.instance?.id ?? 'current')
  const route = navigationTarget('another')
  const next = vi.fn()
  let canUpdate = true
  for (const guard of updates) {
    if ((await guard(route, current, next)) === false) canUpdate = false
  }
  expect(canUpdate).toBe(false)
  let canLeave = true
  for (const guard of guards) {
    if ((await guard(route, current, next)) === false) canLeave = false
  }
  expect(canLeave).toBe(false)
})

/** 校验存在未保存参数时取消退出登录会保留表单草稿。 */
it('模型参数未保存时取消主动退出会保留表单', async () => {
  const { createRouter, createMemoryHistory } =
    await vi.importActual<typeof VueRouter>('vue-router')
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/modeling/instances/:instanceId', component: InstancePage },
    ],
  })
  await router.push('/modeling/instances/i1')
  const workspace = new WorkspaceTabs(router, {
    enabled: ref(true),
    canAccess: () => true,
    reportError: (message) => {
      throw new Error(message)
    },
  })
  workspace.visit()
  const wrapper = await openPage(workspace)
  await button(wrapper, '完整 JSON').trigger('click')
  await wrapper.get('textarea[rows="18"]').setValue('{"nodes":{}}')
  vi.mocked(ui.useConfirm().ask).mockResolvedValue(false)
  expect(await workspace.confirmLogout()).toBe(false)
  expect(
    wrapper.get<HTMLTextAreaElement>('textarea[rows="18"]').element.value,
  ).toBe('{"nodes":{}}')
})

/**
 * 构造指定模型实例对应的路由目标对象。
 * @param instanceId 目标模型实例标识
 */
function navigationTarget(instanceId: string) {
  return {
    params: { instanceId },
    fullPath: `/modeling/instances/${instanceId}`,
    path: `/modeling/instances/${instanceId}`,
    query: {},
    hash: '',
    name: 'modeling-instance',
    matched: [],
    meta: {},
    redirectedFrom: undefined,
  }
}
