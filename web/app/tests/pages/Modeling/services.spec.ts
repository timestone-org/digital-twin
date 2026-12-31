/** @fileoverview 模型服务的账号调用说明、启停与版本状态。 */
import { PERMISSION_CODES } from '@dt/contracts'
import type {
  ModelCallStat,
  ModelDeployment,
  ModelingVersionSummary,
  OpenModelSignature,
  Page,
} from '@dt/contracts'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { DtInput, DtSelect, useConfirm, useToast } from '@dt/ui'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as modeling from '@/api/modeling'
import * as serving from '@/api/modelingServing'
import ServicesPage from '@/pages/Modeling/Services/index.vue'
import CallStatList from '@/pages/Modeling/Services/components/CallStatList.vue'
import DeploymentFormDialog from '@/pages/Modeling/Services/components/DeploymentFormDialog.vue'
import { useAuthStore } from '@/stores/auth'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定 UTC 时间戳
const PLAINTEXT = 'dtmk_this-is-the-only-time-you-see-it' // 禁止出现的明文密钥样本
const mounted: { unmount: () => void }[] = [] // 已挂载待清理的组件包装器列表

/**
 * 将列表包装为单页分页响应。
 * @param items 当前页数据列表
 */
function page<TRow>(items: TRow[]): Page<TRow> {
  return { items, page: 1, size: 20, total: items.length }
}

/** 返回包裹文档主体的 DOM 包装器。 */
function dom() {
  return new DOMWrapper(document.body)
}

/**
 * 构造公开推理模型签名夹具。
 * @param key 输入字段标识
 */
function publicSignature(key = 'temperature'): OpenModelSignature {
  return {
    task: 'regression',
    invoke_url: '/api/v1/platform/open-models/energy-forecast:predict',
    timestamp_key: null,
    inputs: [{ key, label: key, dtype: 'number', is_required: true }],
    output: { task: 'regression' },
  }
}

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/modeling/services', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造模型部署测试夹具。
 * @param over 需要覆盖的部署字段
 */
function deployment(over: Partial<ModelDeployment> = {}): ModelDeployment {
  return {
    id: 'd1',
    code: 'energy-forecast',
    model_version_id: 'v1',
    model_name: '能耗回归',
    model_version: 3,
    task: 'regression',
    name: '能耗预测服务',
    description: null,
    is_enabled: true,
    is_servable: true,
    unservable_reason: null,
    max_rows_per_call: 200,
    rate_limit_per_minute: 60,
    key_count: 1,
    created_by_name: '张三',
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/** 构造模型版本摘要测试夹具。 */
function version(): ModelingVersionSummary {
  return {
    id: 'v1',
    pipeline_id: 'p1',
    run_id: 'r1',
    version: 3,
    name: '能耗回归',
    algo: 'linear_regression',
    task: 'regression',
    is_servable: true,
    serving_channel: 'json',
    unservable_reason: null,
    feature_keys: ['temperature', 'load'],
    target_key: 'energy',
    created_by_name: '张三',
    created_at: STAMP,
  }
}

/**
 * 为认证仓库注入具有指定权限集合的测试用户。
 * @param permissions 用户拥有的权限码列表
 */
function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'u',
    email: 'u@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    permissions,
    role_permissions: permissions,
    direct_permissions: [],
    role: { id: 'r1', name: 'r', description: null, is_builtin: false },
  }
  auth.accessToken = 'token'
}

/**
 * 为模型服务相关接口配置默认模拟返回值。
 * @param rows 部署列表数据
 * @param versions 模型版本摘要列表
 */
function stub(
  rows: ModelDeployment[],
  versions: ModelingVersionSummary[] = [],
): void {
  vi.spyOn(modeling, 'listModelDeploymentsPage').mockResolvedValue(page(rows))
  vi.spyOn(modeling, 'getModelDeployment').mockResolvedValue(
    rows[0] ?? deployment(),
  )
  vi.spyOn(modeling, 'listModelCallStats').mockResolvedValue([])
  vi.spyOn(modeling, 'listModelingVersions').mockResolvedValue(page(versions))
  vi.spyOn(modeling, 'getModelingVersion').mockResolvedValue({
    ...version(),
    signature: {},
    metrics: {},
    fingerprint: {},
    description: null,
  })
}

/** 挂载模型服务页面并登记至待卸载列表。 */
function open() {
  const wrapper = mount(ServicesPage, {
    attachTo: document.body,
    global: { stubs: { Teleport: false } },
  })
  mounted.push(wrapper)
  return wrapper
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  vi.spyOn(serving, 'getOpenModelSignature').mockResolvedValue(
    publicSignature(),
  )
})

afterEach(() => {
  useConfirm().resolve(false)
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  useToast().clear()
  vi.restoreAllMocks()
})

/** 验证模型服务页面的状态展示、调用说明、版本编辑与请求取消。 */
describe('模型服务', () => {
  /** 验证停用状态与版本不可用状态分别展示。 */
  it('停用与「版本不可用」是两回事，各说各的', async () => {
    stub([
      deployment({ is_enabled: false }),
      deployment({
        id: 'd2',
        code: 'other',
        is_servable: false,
        unservable_reason: '模型产物已经不在存储里了',
      }),
    ])
    signIn([PERMISSION_CODES.modelingView])

    open()
    await flushPromises()

    expect(document.body.textContent ?? '').toContain('已停用')
    expect(document.body.textContent ?? '').toContain('不在存储里')
  })

  /** 验证限流与单次行数上限配额同时展示。 */
  it('配额两档都摆出来，用户不必去猜', async () => {
    stub([deployment({ rate_limit_per_minute: 120, max_rows_per_call: 500 })])
    signIn([PERMISSION_CODES.modelingView])

    open()
    await flushPromises()

    expect(document.body.textContent ?? '').toContain('120 次/分')
    expect(document.body.textContent ?? '').toContain('500 行/次')
  })

  /** 验证调用说明采用用户 APIKey 且不获取或签发部署密钥。 */
  it('调用说明使用用户 APIKey，且不获取或签发部署密钥', async () => {
    stub([deployment()])
    const requestSpy = vi.spyOn(client, 'request')
    const requestDataSpy = vi.spyOn(client, 'requestData')
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
    open()
    await flushPromises()
    const access = dom()
      .findAll('button')
      .find((item) => item.text() === '调用说明')
    if (!access) throw new Error('缺少调用说明入口')
    await access.trigger('click')
    await flushPromises()
    expect(document.body.textContent ?? '').toContain(
      '/api/v1/platform/open-models/energy-forecast:predict',
    )
    expect(document.body.textContent ?? '').not.toContain(
      '/api/v1/platform/open-models/energy-forecast:calculate',
    )
    expect(document.body.textContent ?? '').toContain('用户 APIKey')
    expect(document.body.textContent ?? '').toContain('predictions')
    expect(
      dom()
        .findAll('input')
        .some(
          (item) =>
            item.element.value === 'Authorization: Bearer <用户 APIKey>',
        ),
    ).toBe(true)
    expect(
      [...requestSpy.mock.calls, ...requestDataSpy.mock.calls].some(([path]) =>
        path.includes('/api-keys'),
      ),
    ).toBe(false)
    expect(document.body.textContent ?? '').not.toContain('铸一把')
    expect(document.body.textContent ?? '').not.toContain(PLAINTEXT)
  })

  /** 验证只读权限账号不显示新建服务入口。 */
  it('只读账号看不到开通与撤销的入口', async () => {
    stub([deployment()])
    signIn([PERMISSION_CODES.modelingView])

    open()
    await flushPromises()

    const labels = dom()
      .findAll('button')
      .map((item) => item.text())
    expect(labels).not.toContain('开一个服务')
  })

  /** 验证空服务列表展示引导文案。 */
  it('还没开出服务时说清楚下一步去哪儿', async () => {
    stub([])
    signIn([PERMISSION_CODES.modelingView])

    open()
    await flushPromises()

    expect(document.body.textContent ?? '').toContain('暂无已发布模型')
    expect(document.body.textContent ?? '').toContain('训练并发布')
  })

  /** 验证具有发布权限时也不在服务页提供独立新建入口。 */
  it('发布入口集中在工作流与训练记录，不再另建服务', async () => {
    stub([])
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
    open()
    await flushPromises()
    expect(document.body.textContent ?? '').toContain(
      '训练记录中选择成功模型直接发布',
    )
    expect(
      dom()
        .findAll('button')
        .some((item) => item.text() === '开一个服务'),
    ).toBe(false)
  })

  /** 验证编辑既有部署配置时可选择模型版本并查看配额说明。 */
  it('既有部署的配置仍可选择训练版本', async () => {
    stub([deployment()], [version()])
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
    open()
    await flushPromises()
    await dom().get('button[aria-label="编辑配置"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent ?? '').toContain('能耗回归 v3')
    expect(dom().find('[aria-label="单次请求行数上限说明"]').exists()).toBe(
      true,
    )
    expect(dom().find('[aria-label="每分钟调用次数上限说明"]').exists()).toBe(
      true,
    )
  })

  /** 验证模型版本加载失败时显示错误且支持重试恢复。 */
  it('模型版本加载失败时不伪装成空列表，并可重试恢复', async () => {
    stub([deployment()])
    vi.mocked(modeling.getModelingVersion)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({
        ...version(),
        signature: {},
        metrics: {},
        fingerprint: {},
        description: null,
      })
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])

    open()
    await flushPromises()
    await dom().get('button[aria-label="编辑配置"]').trigger('click')
    await flushPromises()

    expect(document.body.textContent ?? '').toContain('模型版本加载失败')
    expect(document.body.textContent ?? '').toContain('请求失败，请重试')
    await dom().get('button[aria-label="重试当前模型版本"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent ?? '').not.toContain('模型版本加载失败')
    expect(modeling.getModelingVersion).toHaveBeenCalledTimes(2)
    expect(modeling.getModelingVersion).toHaveBeenCalledWith(
      'v1',
      expect.any(AbortSignal),
    )
  })

  /** 验证卸载页面时会中止编辑弹窗的版本详情请求。 */
  it('离开页面会中止编辑弹窗的固定模型版本读取', async () => {
    stub([deployment()])
    let signal: AbortSignal | undefined
    vi.mocked(modeling.getModelingVersion).mockImplementation((_id, given) => {
      signal = given
      return new Promise(() => undefined)
    })
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])

    const wrapper = open()
    await flushPromises()
    await dom().get('button[aria-label="编辑配置"]').trigger('click')
    await flushPromises()
    wrapper.unmount()
    mounted.splice(mounted.indexOf(wrapper), 1)

    expect(signal?.aborted).toBe(true)
  })
})

/** 验证切换部署时中止并忽略先前迟到的调用统计响应。 */
it('关闭后打开另一部署时丢弃先前迟到的调用统计', async () => {
  stub([
    deployment(),
    deployment({ id: 'd2', code: 'other', name: '第二服务' }),
  ])
  signIn([PERMISSION_CODES.modelingView])
  let finish: ((rows: ModelCallStat[]) => void) | undefined
  let signal: AbortSignal | undefined
  vi.mocked(modeling.listModelCallStats)
    .mockImplementationOnce((_id, given) => {
      signal = given
      return new Promise((resolve) => {
        finish = resolve
      })
    })
    .mockResolvedValueOnce([{ day: '2026-10-28', total: 2, failed: 0 }])
  const wrapper = open()
  await flushPromises()
  const entries = dom()
    .findAll('button')
    .filter((item) => item.text() === '调用说明')
  await entries[0]?.trigger('click')
  await flushPromises()
  const close = dom()
    .findAll('button')
    .find((item) => item.text() === '关闭')
  if (!close || !finish) throw new Error('调用说明未打开')
  await close.trigger('click')
  expect(signal?.aborted).toBe(true)
  await entries[1]?.trigger('click')
  await flushPromises()
  finish([{ day: '2026-10-27', total: 99, failed: 99 }])
  await flushPromises()
  expect(wrapper.findComponent(CallStatList).props('rows')).toEqual([
    { day: '2026-10-28', total: 2, failed: 0 },
  ])
})

/** 验证调用统计加载失败时显示错误且不渲染统计列表。 */
it('调用统计失败显示错误，关闭后中止请求', async () => {
  stub([deployment()])
  signIn([PERMISSION_CODES.modelingView])
  vi.mocked(modeling.listModelCallStats).mockRejectedValue(new Error('offline'))
  const wrapper = open()
  await flushPromises()
  const entry = dom()
    .findAll('button')
    .find((item) => item.text() === '调用说明')
  if (!entry) throw new Error('缺少调用说明')
  await entry.trigger('click')
  await flushPromises()
  expect(document.body.textContent ?? '').toContain('请求失败，请重试')
  expect(wrapper.findComponent(CallStatList).exists()).toBe(false)
})

/** 验证部署服务支持修改配置、停用与删除操作。 */
it('使用账号鉴权的服务仍可修改配置、启停并删除', async () => {
  stub([deployment()], [version()])
  signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
  const update = vi
    .spyOn(modeling, 'updateModelDeployment')
    .mockResolvedValue(deployment())
  const remove = vi
    .spyOn(modeling, 'deleteModelDeployment')
    .mockResolvedValue(undefined)
  const wrapper = open()
  await flushPromises()
  await dom().get('button[aria-label="编辑配置"]').trigger('click')
  await flushPromises()
  const name = wrapper
    .findAllComponents(DtInput)
    .find((input) => input.props('label') === '服务名称')
  if (!name) throw new Error('未显示名称字段')
  await name.get('input').setValue('已更新服务')
  const save = dom()
    .findAll('button')
    .find((item) => item.text() === '保存')
  if (!save) throw new Error('缺少保存按钮')
  await save.trigger('click')
  await flushPromises()
  expect(update).toHaveBeenCalledWith(
    'd1',
    expect.objectContaining({ name: '已更新服务' }),
  )
  await dom().get('button[aria-label="停用"]').trigger('click')
  expect(useConfirm().pending.value).toMatchObject({
    title: '停用模型服务',
    confirmText: '停用',
    danger: true,
  })
  useConfirm().resolve(true)
  await flushPromises()
  expect(update).toHaveBeenLastCalledWith('d1', { is_enabled: false })
  await dom().get('button[aria-label="删除服务"]').trigger('click')
  useConfirm().resolve(true)
  await flushPromises()
  expect(remove).toHaveBeenCalledWith('d1')
})

/** 验证停用模型服务在取消确认时不发起更新，而启用服务无需二次确认。 */
it('单条停用模型服务需危险确认，取消不发起更新；启用无需确认', async () => {
  stub([deployment({ is_enabled: true })])
  signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
  const update = vi
    .spyOn(modeling, 'updateModelDeployment')
    .mockResolvedValue(deployment({ is_enabled: true }))
  open()
  await flushPromises()

  await dom().get('button[aria-label="停用"]').trigger('click')
  expect(useConfirm().pending.value).toMatchObject({
    title: '停用模型服务',
    confirmText: '停用',
    danger: true,
  })
  expect(useConfirm().pending.value?.message).toContain(deployment().name)
  useConfirm().resolve(false)
  await flushPromises()
  expect(update).not.toHaveBeenCalled()

  while (mounted.length > 0) mounted.pop()?.unmount()
  stub([deployment({ is_enabled: false })])
  open()
  await flushPromises()

  await dom().get('button[aria-label="启用"]').trigger('click')
  await flushPromises()
  expect(useConfirm().pending.value).toBeNull()
  expect(update).toHaveBeenCalledWith('d1', { is_enabled: true })
})

/** 验证版本签名变化时仅在用户确认后附带确认标记重试提交。 */
it.each([false, true])(
  '版本签名变化只在明确确认后提交同一修订 %s',
  async (accepted) => {
    const row = deployment({ revision: 7 })
    const target = { ...version(), id: 'v2', name: '新模型', version: 4 }
    stub([row], [version(), target])
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
    const update = vi
      .spyOn(modeling, 'updateModelDeployment')
      .mockRejectedValueOnce(
        new client.BizError(41435, '模型输入输出签名已改变', 409, 'test'),
      )
      .mockResolvedValue(row)
    const wrapper = open()
    await flushPromises()
    await dom().get('button[aria-label="编辑配置"]').trigger('click')
    await flushPromises()
    const picker = wrapper
      .findAllComponents(DtSelect)
      .find((item) => item.props('label') === '固定模型版本')
    if (!picker) throw new Error('缺少版本选择器')
    picker.vm.$emit('update:modelValue', 'v2')
    await flushPromises()
    const save = dom()
      .findAll('button')
      .find((item) => item.text() === '保存')
    if (!save) throw new Error('缺少保存按钮')
    await save.trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({ model_version_id: 'v2', expected_revision: 7 }),
    )
    expect(useConfirm().pending.value?.message).toContain('输入')
    useConfirm().resolve(accepted)
    await flushPromises()
    expect(update).toHaveBeenCalledTimes(accepted ? 2 : 1)
    if (accepted) {
      expect(update).toHaveBeenLastCalledWith(
        'd1',
        expect.objectContaining({
          model_version_id: 'v2',
          expected_revision: 7,
          is_signature_change_confirmed: true,
        }),
      )
    }
  },
)

/** 验证列表缺少修订号时补读详情并阻止无修订号的换版提交。 */
it('缺少部署修订号时补读详情，只用可核验的修订换版', async () => {
  const old = deployment()
  stub([old], [version()])
  signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
  const update = vi
    .spyOn(modeling, 'updateModelDeployment')
    .mockResolvedValue(old)
  const wrapper = open()
  await flushPromises()
  await dom().get('button[aria-label="编辑配置"]').trigger('click')
  await flushPromises()
  expect(modeling.getModelDeployment).toHaveBeenCalledWith(
    old.id,
    expect.any(AbortSignal),
  )
  wrapper.getComponent(DeploymentFormDialog).vm.$emit('submit', {
    model_version_id: 'new',
    name: old.name,
    max_rows_per_call: 10,
    rate_limit_per_minute: 20,
  })
  await flushPromises()
  expect(update).not.toHaveBeenCalled()
  expect(
    useToast().toasts.value.some((item) => item.message.includes('修订号')),
  ).toBe(true)
})

/** 验证卡片视图下可打开与关闭调用说明抽屉。 */
it('固定发布入口仍可查看与关闭调用说明', async () => {
  stub([deployment()], [version()])
  signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
  open()
  await flushPromises()
  await dom().get('[aria-label="卡片视图"]').trigger('click')
  await dom()
    .findAll('button')
    .find((item) => item.text() === '调用说明')
    ?.trigger('click')
  await flushPromises()
  expect(document.body.textContent ?? '').toContain('用户 APIKey')
  await dom().get('button[aria-label="关闭"]').trigger('click')
  await flushPromises()
  expect(document.body.textContent ?? '').not.toContain('的调用说明')
})

/** 验证调用说明中包含在线试算入口与输入区域。 */
it('部署服务可在页面内输入数据在线试算', async () => {
  stub([deployment()])
  signIn([PERMISSION_CODES.modelingView])
  open()
  await flushPromises()
  const entry = dom()
    .findAll('button')
    .find((item) => item.text() === '调用说明')
  if (!entry) throw new Error('缺少调用说明入口')
  await entry.trigger('click')
  await flushPromises()
  expect(document.body.textContent ?? '').toContain('在线试算')
  expect(dom().find('textarea').exists()).toBe(true)
})

/** 验证调用说明展示部署返回的调用地址与签名地址。 */
it('调用说明展示部署返回的调用与签名地址', async () => {
  stub([
    deployment({
      invoke_url: '/api/v1/platform/open-models/energy-forecast:predict',
      signature_url: '/api/v1/platform/open-models/energy-forecast',
    }),
  ])
  signIn([PERMISSION_CODES.modelingView])
  open()
  await flushPromises()
  await dom()
    .findAll('button')
    .find((item) => item.text() === '调用说明')
    ?.trigger('click')
  await flushPromises()
  expect(document.body.textContent ?? '').toContain(
    'POST /api/v1/platform/open-models/energy-forecast:predict',
  )
  expect(document.body.textContent ?? '').toContain(
    'GET /api/v1/platform/open-models/energy-forecast',
  )
})

/** 验证刷新得到新部署版本时同步更新调用说明中的输入签名。 */
it('刷新到新部署版本时同步调用说明与输入签名', async () => {
  stub([deployment()], [version()])
  signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
  vi.spyOn(modeling, 'updateModelDeployment').mockResolvedValue(deployment())
  let finish: ((rows: Page<ModelDeployment>) => void) | undefined
  vi.mocked(modeling.listModelDeploymentsPage)
    .mockResolvedValueOnce(page([deployment()]))
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  open()
  await flushPromises()
  await dom().get('button[aria-label="编辑配置"]').trigger('click')
  await flushPromises()
  await dom()
    .findAll('button')
    .find((item) => item.text() === '保存')
    ?.trigger('click')
  await flushPromises()
  await dom()
    .findAll('button')
    .find((item) => item.text() === '调用说明')
    ?.trigger('click')
  await flushPromises()
  vi.mocked(serving.getOpenModelSignature).mockResolvedValue(
    publicSignature('power'),
  )
  if (!finish) throw new Error('没有部署刷新请求')
  finish(page([deployment({ model_version_id: 'v2', model_version: 4 })]))
  await flushPromises()
  expect(dom().get('[aria-label="输入字段"]').text()).toContain('power')
  expect(dom().get('[aria-label="输入字段"]').text()).not.toContain(
    'temperature',
  )
})

/** 验证并发刷新时迟到的旧响应不会覆盖最新部署数据。 */
it('并发刷新时迟到的旧列表不能覆盖当前部署', async () => {
  stub([deployment()])
  signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
  vi.spyOn(modeling, 'updateModelDeployment').mockResolvedValue(deployment())
  let first: ((rows: Page<ModelDeployment>) => void) | undefined
  let second: ((rows: Page<ModelDeployment>) => void) | undefined
  vi.mocked(modeling.listModelDeploymentsPage)
    .mockResolvedValueOnce(page([deployment()]))
    .mockImplementationOnce(() => new Promise((resolve) => (first = resolve)))
    .mockImplementationOnce(() => new Promise((resolve) => (second = resolve)))
  open()
  await flushPromises()
  await dom().get('button[aria-label="停用"]').trigger('click')
  useConfirm().resolve(true)
  await flushPromises()
  await dom().get('button[aria-label="停用"]').trigger('click')
  useConfirm().resolve(true)
  await flushPromises()
  if (!first || !second) throw new Error('没有两次部署刷新')
  second(page([deployment({ name: '最新部署' })]))
  await flushPromises()
  first(page([deployment({ name: '旧部署' })]))
  await flushPromises()
  expect(document.body.textContent ?? '').toContain('最新部署')
  expect(document.body.textContent ?? '').not.toContain('旧部署')
})

/** 验证卸载页面时会中止正在进行的部署列表请求。 */
it('卸载页面时取消部署列表读取', async () => {
  stub([])
  let signal: AbortSignal | undefined
  vi.mocked(modeling.listModelDeploymentsPage).mockImplementation(
    (_query, given) => {
      signal = given
      return new Promise(() => undefined)
    },
  )
  signIn([PERMISSION_CODES.modelingView])
  const wrapper = open()
  await flushPromises()
  wrapper.unmount()
  mounted.splice(mounted.indexOf(wrapper), 1)
  expect(signal?.aborted).toBe(true)
})
