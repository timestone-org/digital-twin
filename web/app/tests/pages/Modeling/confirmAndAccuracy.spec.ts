/**
 * @fileoverview 建模画布取消防连点与切流收起、底部 Toast 避让、实例取消确认及表单弹窗忙碌与配额契约测试。
 */
import '@/testing/katexDom'
import { PERMISSION_CODES } from '@dt/contracts'
import type {
  ModelingOperator,
  ModelingPipeline,
  ModelingRun,
  ModelingTemplate,
  ModelingVersionSummary,
} from '@dt/contracts'
import {
  DtButton,
  DtInput,
  DtModal,
  DtNumberInput,
  useConfirm,
  useToast,
} from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

import * as hierarchy from '@/api/hierarchy'
import * as modeling from '@/api/modeling'
import * as templatesApi from '@/api/modelingTemplates'
import CanvasPage from '@/pages/Modeling/Canvas/index.vue'
import CanvasHeaderToolbar from '@/pages/Modeling/Canvas/components/CanvasHeaderToolbar.vue'
import CanvasMenu from '@/pages/Modeling/Canvas/components/CanvasMenu.vue'
import CanvasToolbar from '@/pages/Modeling/Canvas/components/CanvasToolbar.vue'
import CanvasWorkspaceBar from '@/pages/Modeling/Canvas/components/CanvasWorkspaceBar.vue'
import EditorCanvas from '@/pages/Modeling/Canvas/components/EditorCanvas.vue'
import RenameNodeDialog from '@/pages/Modeling/Canvas/components/RenameNodeDialog.vue'
import ResultDialog from '@/pages/Modeling/Canvas/components/ResultDialog.vue'
import InstancePage from '@/pages/Modeling/Instance/index.vue'
import DeployModelDialog from '@/pages/Modeling/Instance/components/DeployModelDialog.vue'
import BindDialog from '@/pages/Modeling/Models/components/BindDialog.vue'
import VersionNameDialog from '@/pages/Modeling/Models/components/VersionNameDialog.vue'
import DeploymentFormDialog from '@/pages/Modeling/Services/components/DeploymentFormDialog.vue'
import PublishTemplateDialog from '@/pages/Modeling/components/PublishTemplateDialog.vue'
import { useAuthStore } from '@/stores/auth'
import {
  configuration,
  deployment,
  run,
  version,
  versionSummary,
} from '@/testing/modelingTemplateFixtures'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定 UTC 时间戳
const mounted: { unmount: () => void }[] = [] // 已挂载待卸载的组件包装器列表

// 测试用基础算子定义
const OPERATOR: ModelingOperator = {
  code: 'test',
  name: '测试算子',
  description: '',
  category: 'source',
  spec_version: '1',
  icon: 'table',
  inputs: [],
  outputs: [],
  config_schema: {},
  fit_required: false,
  serving_enabled: false,
  serving_window_required: false,
  serving_channel: 'json',
}

// 含单个节点的测试流水线
const PIPELINE_ONE: ModelingPipeline = {
  id: 'p1',
  code: 'pipe_one',
  name: '流水线一',
  description: null,
  node_count: 1,
  source_table_codes: [],
  created_by_name: null,
  created_at: STAMP,
  updated_at: STAMP,
  graph: {
    format_version: '1',
    nodes: [
      {
        id: 'n1',
        operator: 'test',
        alias: '节点一',
        config: {},
        position: { left: 100, top: 100 },
      },
    ],
    edges: [],
  },
}

// 切换目标空测试流水线
const PIPELINE_TWO: ModelingPipeline = {
  ...PIPELINE_ONE,
  id: 'p2',
  code: 'pipe_two',
  name: '流水线二',
  node_count: 0,
  graph: { format_version: '1', nodes: [], edges: [] },
}

// 测试用模板发布返回夹具
const PUBLISHED_TEMPLATE: ModelingTemplate = {
  id: 't1',
  pipeline_id: 'p1',
  code: 'energy',
  name: '能耗模板',
  description: null,
  node_count: 1,
  task: 'regression',
  version: 1,
  is_enabled: true,
  created_by_name: '测试员',
  created_at: STAMP,
  updated_at: STAMP,
}

/**
 * 写入指定权限集合的测试登录态。
 * @param permissions 授予的权限码列表
 */
function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'test-user',
    username: 'tester',
    email: 'tester@example.test',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    role: { id: 'r1', name: 'admin', description: null, is_builtin: false },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  }
  auth.accessToken = 'test-token'
}

/**
 * 按精确文案查找按钮组件包装器。
 * @param wrapper 组件包装器
 * @param label 目标按钮文案
 */
function buttonByText(wrapper: VueWrapper, label: string) {
  const found = wrapper
    .findAll('button')
    .find((item) => item.text().trim() === label)
  if (!found) throw new Error(`找不到按钮：${label}`)
  return found
}

/**
 * 构造指定状态的建模运行夹具。
 * @param status 目标运行状态
 */
function runWithStatus(status: ModelingRun['status']): ModelingRun {
  return { ...run, id: 'r1', pipeline_id: 'p1', status }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(hierarchy, 'capabilities').mockResolvedValue({
    is_enabled: false,
    history_limit: 10,
    max_edges: 10,
    max_nodes: 10,
  })
})

afterEach(() => {
  useConfirm().resolve(false)
  useToast().clear()
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** 验证画布顶栏取消防连点、底部缩放栏 Toast 避让及切换工作流时的浮层清理。 */
describe('画布取消防连点、Toast 避让与切工作流收起浮层', () => {
  /** 验证取消请求在途或状态为 cancelling 时禁用取消按钮并展示加载态。 */
  it('取消请求在途或状态为 cancelling 时禁用取消按钮并显示加载态', async () => {
    signIn([
      PERMISSION_CODES.modelingView,
      PERMISSION_CODES.modelingManage,
      PERMISSION_CODES.modelingRun,
    ])
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:any(.*)', component: { template: '<div />' } }],
    })
    await router.push('/modeling/pipelines/p1')
    const wrapper = mount(CanvasHeaderToolbar, {
      attachTo: document.body,
      props: {
        pipeline: PIPELINE_ONE,
        run: runWithStatus('running'),
        isReplaying: false,
        isReadonly: false,
        isDirty: false,
        isSaving: false,
        isRunning: true,
        isStarting: false,
        isCancelling: true,
        isRunBlocked: false,
        isSaveBlocked: false,
        isKeepingFrames: false,
      },
      global: { plugins: [router] },
    })
    mounted.push(wrapper)

    const cancellingBtn = buttonByText(wrapper, '正在取消…')
    expect(cancellingBtn.attributes('disabled')).toBeDefined()
    expect(cancellingBtn.attributes('aria-busy')).toBe('true')
    await cancellingBtn.trigger('click')
    expect(wrapper.emitted('cancel')).toBeUndefined()

    await wrapper.setProps({
      isCancelling: false,
      run: runWithStatus('cancelling'),
    })
    const statusCancellingBtn = buttonByText(wrapper, '正在取消…')
    expect(statusCancellingBtn.attributes('disabled')).toBeDefined()
    expect(statusCancellingBtn.attributes('aria-busy')).toBe('true')
    await statusCancellingBtn.trigger('click')
    expect(wrapper.emitted('cancel')).toBeUndefined()

    await wrapper.setProps({
      isCancelling: false,
      run: runWithStatus('running'),
    })
    const activeBtn = buttonByText(wrapper, '取消训练')
    expect(activeBtn.attributes('disabled')).toBeUndefined()
    await activeBtn.trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  /** 验证画布底部缩放栏根容器带有底部 Toast 避让属性。 */
  it('画布底部缩放栏声明 data-dt-toast-avoid="bottom"', () => {
    const wrapper = mount(CanvasToolbar, {
      props: {
        zoom: 1,
        isSnapping: true,
        isReadonly: false,
        hasNodes: true,
      },
    })
    mounted.push(wrapper)

    expect(
      wrapper.get('[role="toolbar"]').attributes('data-dt-toast-avoid'),
    ).toBe('bottom')
  })

  /** 验证切换工作流路由时同步关闭结果弹窗、训练历史、重命名弹窗与右键菜单。 */
  it('切换画布工作流时同步关闭结果弹窗、训练历史、重命名与右键菜单', async () => {
    signIn([
      PERMISSION_CODES.modelingView,
      PERMISSION_CODES.modelingManage,
      PERMISSION_CODES.modelingRun,
    ])
    vi.spyOn(modeling, 'listModelingOperators').mockResolvedValue([OPERATOR])
    vi.spyOn(modeling, 'getModelingPipeline').mockImplementation((id) =>
      Promise.resolve(id === 'p2' ? PIPELINE_TWO : PIPELINE_ONE),
    )
    vi.spyOn(modeling, 'listModelingRuns').mockResolvedValue({
      items: [],
      page: 1,
      size: 50,
      total: 0,
    })
    vi.spyOn(modeling, 'validateModelingGraph').mockResolvedValue({
      is_valid: true,
      issues: [],
      known_columns: {},
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/modeling/pipelines/:pipelineId', component: CanvasPage },
        { path: '/modeling/pipelines', component: { template: '<div />' } },
      ],
    })
    await router.push('/modeling/pipelines/p1')
    const wrapper = mount(RouterView, {
      attachTo: document.body,
      global: { plugins: [router], stubs: { Teleport: true } },
    })
    mounted.push(wrapper)
    await flushPromises()

    const canvas = wrapper.getComponent(EditorCanvas)
    const target = { nodeId: 'n1', edgeId: null }
    wrapper.getComponent(CanvasWorkspaceBar).vm.$emit('history')
    canvas.vm.$emit('openResult', 'n1')
    canvas.vm.$emit('openMenu', { x: 10, y: 10 }, target)
    await flushPromises()
    wrapper.getComponent(CanvasMenu).vm.$emit('pick', 'rename')
    canvas.vm.$emit('openMenu', { x: 20, y: 20 }, target)
    await flushPromises()

    const historyModal = wrapper
      .findAllComponents(DtModal)
      .find((modal) => modal.props('title') === '训练历史')
    expect(historyModal?.props('modelValue')).toBe(true)
    expect(wrapper.getComponent(ResultDialog).props('nodeId')).toBe('n1')
    expect(wrapper.getComponent(RenameNodeDialog).props('alias')).toBe('节点一')
    expect(wrapper.getComponent(CanvasMenu).props('menu')).not.toBeNull()

    await router.push('/modeling/pipelines/p2')
    await flushPromises()

    expect(historyModal?.props('modelValue')).toBe(false)
    expect(wrapper.getComponent(ResultDialog).props('nodeId')).toBeNull()
    expect(wrapper.getComponent(RenameNodeDialog).props('alias')).toBeNull()
    expect(wrapper.getComponent(CanvasMenu).props('menu')).toBeNull()
  })
})

/** 验证模型实例详情页单条取消训练的二次确认与 cancelling 态防连点。 */
describe('模型实例页单条取消训练二次确认与防连点', () => {
  /**
   * 挂载带指定最新运行状态的模型实例详情页。
   * @param status 最新运行状态
   */
  async function mountInstance(status: ModelingRun['status']) {
    if (!configuration.instance?.latest_run) throw new Error('缺少实例夹具')
    signIn([
      PERMISSION_CODES.modelingView,
      PERMISSION_CODES.modelingManage,
      PERMISSION_CODES.modelingRun,
      PERMISSION_CODES.modelingPublish,
    ])
    const model = {
      ...configuration.instance,
      latest_run: { ...configuration.instance.latest_run, status },
    }
    vi.spyOn(templatesApi, 'getInstanceConfiguration').mockResolvedValue({
      ...structuredClone(configuration),
      instance: model,
    })
    vi.spyOn(templatesApi, 'getInstance').mockResolvedValue(model)
    vi.spyOn(modeling, 'listModelingRuns').mockResolvedValue({
      items: [model.latest_run],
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
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/modeling/instances/:instanceId', component: InstancePage },
        { path: '/modeling/instances', component: { template: '<div />' } },
      ],
    })
    await router.push(`/modeling/instances/${model.id}`)
    const wrapper = mount(RouterView, {
      attachTo: document.body,
      global: { plugins: [router], stubs: { Teleport: true } },
    })
    mounted.push(wrapper)
    await flushPromises()
    return wrapper
  }

  /** 验证实例页点击取消训练前弹出危险确认，拒绝时不发请求，确认后才取消。 */
  it('实例页取消训练前需危险确认，拒绝不发请求且确认后提交取消', async () => {
    const cancelSpy = vi
      .spyOn(modeling, 'cancelModelingRun')
      .mockResolvedValue(runWithStatus('cancelling'))
    const wrapper = await mountInstance('running')

    await buttonByText(wrapper, '取消训练').trigger('click')
    expect(useConfirm().pending.value).toMatchObject({
      title: '取消训练',
      danger: true,
    })
    useConfirm().resolve(false)
    await flushPromises()
    expect(cancelSpy).not.toHaveBeenCalled()

    await buttonByText(wrapper, '取消训练').trigger('click')
    useConfirm().resolve(true)
    await flushPromises()
    expect(cancelSpy).toHaveBeenCalledWith(run.id)
  })

  /** 验证实例处于 cancelling 状态时取消按钮禁用且显示加载态。 */
  it('实例处于 cancelling 状态时禁用取消训练按钮并展示加载态', async () => {
    const wrapper = await mountInstance('cancelling')
    const cancelBtn = buttonByText(wrapper, '正在取消…')
    expect(cancelBtn.attributes('disabled')).toBeDefined()
    expect(cancelBtn.attributes('aria-busy')).toBe('true')
  })
})

/** 验证建模业务弹窗在忙碌期的关闭拦截、未提交守卫与配额精度行为。 */
describe('建模表单弹窗忙碌禁关与配额准确性', () => {
  /** 验证部署编辑弹窗在忙碌期通过 prevent-close 拦截关闭并禁用取消按钮。 */
  it('DeploymentFormDialog 忙碌期透传 prevent-close 并禁用取消按钮', async () => {
    vi.spyOn(modeling, 'getModelingVersion').mockResolvedValue(version)
    vi.spyOn(modeling, 'listModelingVersions').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    const wrapper = mount(DeploymentFormDialog, {
      props: { deployment, isBusy: true },
      global: { stubs: { Teleport: true } },
    })
    mounted.push(wrapper)
    await flushPromises()

    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(buttonByText(wrapper, '取消').attributes('disabled')).toBeDefined()
    await wrapper.get('.dt-modal__backdrop').trigger('click')
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    await buttonByText(wrapper, '取消').trigger('click')
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  /** 验证实例部署弹窗配额仅接收整数、切版本重置默认值且异步切版不锁死提交态。 */
  it('DeployModelDialog 配额仅接收整数、切版本重置默认值且异步切版解除忙碌态', async () => {
    let finishDeploy: ((value: typeof deployment) => void) | undefined
    vi.spyOn(templatesApi, 'deployInstance').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishDeploy = resolve
        }),
    )
    const onClose = vi.fn()
    const onDeployed = vi.fn()
    const versionRef = ref<ModelingVersionSummary | null>(versionSummary)
    const Host = defineComponent({
      /** 渲染响应版本变化的模型部署弹窗。 */
      setup() {
        return () =>
          h(DeployModelDialog, {
            instanceId: versionSummary.pipeline_id,
            version: versionRef.value,
            onClose,
            onDeployed,
          })
      },
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/deploy', component: Host }],
    })
    await router.push('/deploy')
    const wrapper = mount(RouterView, {
      global: { plugins: [router], stubs: { Teleport: true } },
    })
    mounted.push(wrapper)
    await flushPromises()

    const numInputs = wrapper.findAllComponents(DtNumberInput)
    const maxRowsInput = numInputs.find(
      (field) => field.props('label') === '单次最大行数',
    )
    const rateInput = numInputs.find(
      (field) => field.props('label') === '每分钟调用次数',
    )
    expect(maxRowsInput?.props('range')).toEqual({
      min: 1,
      max: 1000,
      precision: 0,
    })
    expect(rateInput?.props('range')).toEqual({
      min: 1,
      max: 6000,
      precision: 0,
    })

    await maxRowsInput?.get('input').setValue('12.7')
    await maxRowsInput?.get('input').trigger('change')
    await rateInput?.get('input').setValue('59.4')
    await rateInput?.get('input').trigger('change')
    expect(maxRowsInput?.props('modelValue')).toBe(13)
    expect(rateInput?.props('modelValue')).toBe(59)

    versionRef.value = { ...versionSummary, id: 'v2', name: '第二版' }
    await flushPromises()
    expect(maxRowsInput?.props('modelValue')).toBe(200)
    expect(rateInput?.props('modelValue')).toBe(60)

    const cancelButton = wrapper
      .findAllComponents(DtButton)
      .find((item) => item.text().trim() === '取消')
    expect(cancelButton?.props('intent')).toBe('neutral')

    const codeInput = wrapper
      .findAllComponents(DtInput)
      .find((field) => field.props('label') === '服务编码')
    await codeInput?.get('input').setValue('service-alpha')
    await buttonByText(wrapper, '部署模型').trigger('click')
    await flushPromises()

    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(buttonByText(wrapper, '取消').attributes('disabled')).toBeDefined()
    const submittingBtn = buttonByText(wrapper, '正在部署…')
    expect(submittingBtn.attributes('aria-busy')).toBe('true')
    await wrapper.get('.dt-modal__backdrop').trigger('click')
    expect(onClose).not.toHaveBeenCalled()

    versionRef.value = { ...versionSummary, id: 'v3', name: '第三版' }
    await flushPromises()
    finishDeploy?.(deployment)
    await flushPromises()

    expect(onDeployed).not.toHaveBeenCalled()
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)
    const resetCancel = buttonByText(wrapper, '取消')
    const resetSubmit = buttonByText(wrapper, '部署模型')
    expect(resetCancel.attributes('disabled')).toBeUndefined()
    expect(resetSubmit.attributes('aria-busy')).toBeUndefined()
  })

  /** 验证公式绑定弹窗启用未提交脏守卫并在忙碌期拦截关闭与取消按钮。 */
  it('BindDialog 具备未提交脏守卫且在忙碌期禁关并禁用取消按钮', async () => {
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
    const wrapper = mount(BindDialog, {
      props: { version, isBusy: false },
      global: { stubs: { Teleport: true } },
    })
    mounted.push(wrapper)
    await flushPromises()

    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(false)
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)

    await wrapper.get('input').setValue('predict_power')
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(true)
    await wrapper.get('.dt-modal__backdrop').trigger('click')
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(wrapper.text()).toContain('存在未提交的更改')

    await wrapper.setProps({ isBusy: true })
    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(buttonByText(wrapper, '取消').attributes('disabled')).toBeDefined()
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  /** 验证模型改名弹窗在忙碌期拦截关闭并禁用取消按钮。 */
  it('VersionNameDialog 忙碌期透传 prevent-close 并禁用取消按钮', async () => {
    const wrapper = mount(VersionNameDialog, {
      props: { version, isBusy: true },
      global: { stubs: { Teleport: true } },
    })
    mounted.push(wrapper)
    await flushPromises()

    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(buttonByText(wrapper, '取消').attributes('disabled')).toBeDefined()
    await wrapper.get('.dt-modal__backdrop').trigger('click')
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  /** 验证模板发布弹窗在提交中透传 prevent-close、按钮加载态并在切目标后复位。 */
  it('PublishTemplateDialog 提交中显示加载态、拦截关闭并在切换目标后复位', async () => {
    let finishPublish: ((value: ModelingTemplate) => void) | undefined
    vi.spyOn(templatesApi, 'publishTemplate').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishPublish = resolve
        }),
    )
    const wrapper = mount(PublishTemplateDialog, {
      props: { pipeline: { id: 'p1', name: '能耗工作流' } },
      global: { stubs: { Teleport: true } },
    })
    mounted.push(wrapper)

    await buttonByText(wrapper, '保存模板').trigger('click')
    await flushPromises()

    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(true)
    expect(buttonByText(wrapper, '取消').attributes('disabled')).toBeDefined()
    const savingBtn = buttonByText(wrapper, '保存中…')
    expect(savingBtn.attributes('aria-busy')).toBe('true')
    await wrapper.get('.dt-modal__backdrop').trigger('click')
    expect(wrapper.emitted('close')).toBeUndefined()

    await wrapper.setProps({ pipeline: { id: 'p2', name: '新工作流' } })
    finishPublish?.(PUBLISHED_TEMPLATE)
    await flushPromises()

    expect(wrapper.getComponent(DtModal).props('preventClose')).toBe(false)
    const idleBtn = buttonByText(wrapper, '保存模板')
    expect(idleBtn.attributes('aria-busy')).toBeUndefined()
  })
})
