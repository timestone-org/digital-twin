/**
 * @fileoverview 模型点位绑定页签的懒加载、配置保存、点位搜索、即时下发与并发保护测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { effectScope, ref } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { AcModelPublication, ModelPublishResult } from '@dt/contracts'
import { DtButton, DtSelect, useConfirm, useToast } from '@dt/ui'

import { BizError } from '@/api/client'
import * as hvac from '@/api/hvac'
import * as opcua from '@/api/opcua'
import PublicationPanel from '@/pages/Hvac/ModelDetail/components/PublicationPanel.vue'
import DetailPage from '@/pages/Hvac/ModelDetail/index.vue'
import { usePublication } from '@/pages/Hvac/ModelDetail/scripts/usePublication'
import { useAuthStore } from '@/stores/auth'
import { STAMP, model, predictionPage } from '@/testing/modelFixtures'

const INSTANCE = 'inst-1' // 示例服务实例标识
const REGION = 'node-region' // 区域推荐点位标识
const NODE_A = 'node-a' // 组合 A 点位标识
const NODE_B = 'node-b' // 组合 B 点位标识

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({
    path: '/hvac/models/m1',
    params: { modelId: 'm1' },
    query: {},
  }),
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn(),
  RouterLink: { template: '<a><slot /></a>' },
}))

/** 设置具备模型管理权限的当前用户。 */
function signIn(): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    role_permissions: ['ac:view', 'ac:manage'],
    direct_permissions: [],
    permissions: ['ac:view', 'ac:manage'],
  }
  auth.accessToken = 'token'
}

/** 构造服务实例分页测试数据。 */
function instancePage() {
  return {
    items: [
      {
        id: INSTANCE,
        name: '生产线仿真',
        description: null,
        endpoint_path: '/line-1',
        endpoint_url: 'opc.tcp://host:4840/line-1',
        port: 4840,
        namespace_uri: 'urn:test',
        security_policies: ['NoSecurity' as const],
        is_anonymous_allowed: true,
        is_autostart: false,
        desired_state: 'running' as const,
        is_running: true,
        has_pending_restart: false,
        pending_fields: [],
        certificate: { fingerprint: null, subject: null, expires_at: null },
        node_count: 3,
        session_count: 0,
        created_at: STAMP,
        updated_at: STAMP,
      },
    ],
    page: 1,
    size: 100,
    total: 1,
  }
}

/** 构造点位节点分页测试数据。 */
function nodePage() {
  const base = {
    instance_id: INSTANCE,
    parent_id: null,
    node_class: 'variable' as const,
    identifier_kind: 'string' as const,
    value_rank: -1,
    array_dimensions: null,
    access_level: 3,
    initial_value: null,
    description: null,
    created_at: STAMP,
    updated_at: STAMP,
  }
  return {
    items: [
      {
        ...base,
        id: REGION,
        identifier: 'Recommend',
        node_id: 'ns=2;s=Recommend',
        browse_name: 'Recommend',
        data_type: 'string' as const,
      },
      {
        ...base,
        id: NODE_A,
        identifier: 'SetA',
        node_id: 'ns=2;s=SetA',
        browse_name: 'SetA',
        data_type: 'double' as const,
      },
      {
        ...base,
        id: NODE_B,
        identifier: 'SetB',
        node_id: 'ns=2;s=SetB',
        browse_name: 'SetB',
        data_type: 'float' as const,
      },
      {
        ...base,
        id: 'node-ro',
        identifier: 'ReadOnly',
        node_id: 'ns=2;s=ReadOnly',
        browse_name: 'ReadOnly',
        data_type: 'double' as const,
        access_level: 1,
      },
    ],
    page: 1,
    size: 200,
    total: 4,
  }
}

/**
 * 构造模型发布绑定配置测试数据。
 * @param over 需要覆盖的配置字段
 */
function publication(
  over: Partial<AcModelPublication> = {},
): AcModelPublication {
  return {
    model_id: 'm1',
    opcua_instance_id: INSTANCE,
    recommendation_node_id: REGION,
    recommendation_identifier: 'Recommend',
    shutdown_loss_node_id: null,
    shutdown_loss_identifier: null,
    is_enabled: true,
    is_fully_bound: true,
    unbound_set_keys: [],
    set_bindings: [
      { set_key: 'K11', node_id: NODE_A, identifier: 'SetA', is_serving: true },
      {
        set_key: 'K11+K12',
        node_id: NODE_B,
        identifier: 'SetB',
        is_serving: true,
      },
    ],
    last_published_at: '2026-08-15T09:59:30.000Z',
    last_status: 'ok',
    last_error: null,
    ...over,
  }
}

/** 构造即时下发结果测试数据。 */
function publishResult(): ModelPublishResult {
  return {
    model_id: 'm1',
    status: 'ok',
    published_at: '2026-08-15T10:00:00.000Z',
    written_count: 3,
    items: [
      {
        kind: 'recommendation',
        set_key: null,
        identifier: 'Recommend',
        value: 'K11+K12',
        is_written: true,
        error: null,
      },
      {
        kind: 'startup_duration',
        set_key: 'K11',
        identifier: 'SetA',
        value: 12.4,
        is_written: true,
        error: null,
      },
      {
        kind: 'startup_duration',
        set_key: 'K11+K12',
        identifier: 'SetB',
        value: 0,
        is_written: true,
        error: null,
      },
    ],
    error: null,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  signIn()
  document.body.innerHTML = ''
  useToast().clear()
  vi.spyOn(hvac, 'getAcModel').mockResolvedValue(model())
  vi.spyOn(hvac, 'listModelPredictions').mockResolvedValue(predictionPage([]))
  vi.spyOn(opcua, 'listInstances').mockResolvedValue(instancePage())
  vi.spyOn(opcua, 'listNodes').mockResolvedValue(nodePage())
  vi.spyOn(opcua, 'getNode').mockImplementation((_instanceId, id) => {
    const matched = nodePage().items.find((row) => row.id === id)
    return matched
      ? Promise.resolve(matched)
      : Promise.reject(new Error('节点不存在'))
  })
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/** 挂载模型详情页并切换至点位绑定页签。 */
async function openTab() {
  const wrapper = mount(DetailPage, { attachTo: document.body })
  await flushPromises()
  const tab = wrapper
    .findAll('button')
    .find((node) => node.text() === '点位绑定')
  await tab?.trigger('click')
  await flushPromises()
  return wrapper
}

/** 初始化发布配置控制器并挂载绑定面板。 */
async function openPublication() {
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  const controller = scope.run(() => usePublication(() => 'm1', model))
  if (controller === undefined) throw new Error('发布配置页签未初始化')
  const wrapper = mount(PublicationPanel, {
    attachTo: document.body,
    props: { publication: controller },
  })
  await controller.load()
  await flushPromises()
  return { controller, wrapper }
}

/** 点位绑定页签交互与契约相关测试。 */
describe('点位绑定页签', () => {
  /** 验证未切换至点位绑定页签时不提前加载实例列表。 */
  it('⚠ 不点进去就不打 opcua-server——页签是懒加载的', async () => {
    mount(DetailPage, { attachTo: document.body })
    await flushPromises()
    expect(opcua.listInstances).not.toHaveBeenCalled()
  })

  /** 验证关机时长点位可独立保存并在下发回执中展示。 */
  it('选择关机时长点位后单独保存，并在回执中辨认其用途', async () => {
    const saved = publication({
      recommendation_node_id: null,
      recommendation_identifier: null,
      set_bindings: [],
      shutdown_loss_node_id: NODE_A,
      shutdown_loss_identifier: 'SetA',
    })
    vi.spyOn(hvac, 'getModelPublication')
      .mockResolvedValueOnce({
        ...saved,
        shutdown_loss_node_id: null,
        shutdown_loss_identifier: null,
        is_fully_bound: false,
      })
      .mockResolvedValue(saved)
    const update = vi
      .spyOn(hvac, 'putModelPublication')
      .mockResolvedValue(saved)
    const response = publishResult()
    vi.spyOn(hvac, 'publishModelNow').mockResolvedValue({
      ...response,
      written_count: 1,
      items: [
        {
          kind: 'shutdown_loss',
          set_key: null,
          identifier: 'SetA',
          value: 14.5,
          error: null,
          is_written: true,
        },
      ],
    })
    const { wrapper } = await openPublication()
    await wrapper.setProps({ mode: 'shutdown' })
    expect(wrapper.text()).not.toContain('区域推荐')
    expect(wrapper.text()).not.toContain('个组合已绑')
    const control = wrapper
      .findAllComponents(DtSelect)
      .find((item) => item.props('ariaLabel') === '全停至失标（分钟） 的点位')
    if (!control) throw new Error('关机失标点位选择器缺失')
    control.vm.$emit('update:modelValue', NODE_A)
    await flushPromises()
    /**
     * 按按钮文本点击对应操作按钮。
     * @param label 按钮显示文本
     */
    const press = async (label: string) => {
      const button = wrapper
        .findAllComponents(DtButton)
        .find((item) => item.text() === label)
      if (!button) throw new Error('缺少按钮 ' + label)
      await button.trigger('click')
      await flushPromises()
    }
    await press('保存绑定')
    expect(update).toHaveBeenCalledWith('m1', {
      opcua_instance_id: INSTANCE,
      recommendation_node_id: null,
      shutdown_loss_node_id: NODE_A,
      set_bindings: [],
      is_enabled: true,
    })
    await press('立刻下发一次')
    useConfirm().resolve(true)
    await flushPromises()
    expect(wrapper.text()).toContain('14.5')
    expect(wrapper.text()).toContain('写进 1 个点位')
  })

  /** 验证搜索可命中后续分页可写节点并保留已选值。 */
  it('第 201 个可写节点可按标识查找，已绑定值跨搜索保留', async () => {
    const saved = publication()
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(saved)
    const base = nodePage().items[1]
    if (!base) throw new Error('缺少节点夹具')
    const late = {
      ...base,
      id: 'node-201',
      browse_name: '尾部',
      identifier: 'Tail',
      node_id: 'ns=2;s=Tail',
    }
    const nodes = Array.from({ length: 200 }, (_, index) => ({
      ...base,
      id: String(index),
      access_level: 1,
    })).concat(late)
    const search = vi
      .mocked(opcua.listNodes)
      .mockImplementation((_id, query = {}) => {
        const page = query.page ?? 1
        const size = query.size ?? 200
        const items = query.q
          ? nodes.filter((n) => n.node_id.includes(query.q ?? ''))
          : nodes
        return Promise.resolve({
          items: items.slice((page - 1) * size, page * size),
          page,
          size,
          total: items.length,
        })
      })
    const page = await openTab()
    const trigger = page.get('[aria-label="K11 的点位"]')
    expect(trigger.text()).toContain('SetA')
    await trigger.trigger('click')
    await flushPromises()
    const input = document.querySelector<HTMLInputElement>(
      '.dt-select-menu input',
    )
    if (!input) throw new Error('缺少点位搜索')
    input.value = 'ns=2;s=Tail'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() =>
      expect(
        search.mock.calls.some(([, query]) => query?.q === 'ns=2;s=Tail'),
      ).toBe(true),
    )
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((o) => o.textContent?.includes('尾部'))
    if (!option) throw new Error('第 201 个节点不可选')
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    )
    await flushPromises()
    await trigger.trigger('click')
    await flushPromises()
    expect(trigger.text()).toContain('尾部')
  })

  /** 验证目录跨页版本变化时提示变更并支持重新读取。 */
  it('节点目录跨页变更时放弃混合数据，可重新读取当前版本', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    const current = nodePage()
    const read = vi
      .mocked(opcua.listNodes)
      .mockResolvedValueOnce({ ...current, total: 201, revision: 'first' })
      .mockResolvedValueOnce({
        ...current,
        page: 2,
        total: 201,
        revision: 'second',
      })
      .mockResolvedValueOnce({ ...current, revision: 'second' })
    const wrapper = await openTab()
    await wrapper.get('[aria-label="K11 的点位"]').trigger('click')
    await flushPromises()
    /**
     * 按文本点击菜单内的操作按钮。
     * @param label 按钮显示文本
     */
    const click = async (label: string) => {
      const action = [
        ...document.querySelectorAll<HTMLButtonElement>(
          '.dt-select-menu button',
        ),
      ].find((el) => el.textContent?.trim() === label)
      if (!action) throw new Error('目录操作缺失：' + label)
      action.click()
      await flushPromises()
    }
    await click('加载更多')
    expect(document.querySelector('.dt-select-menu')?.textContent).toContain(
      '目录已变化',
    )
    await click('重新读取')
    expect(read.mock.calls.map(([, query]) => query?.page)).toEqual([1, 2, 1])
    expect(
      [...document.querySelectorAll('[role="option"]')].map((n) =>
        n.textContent?.trim(),
      ),
    ).toContain('SetA（ns=2;s=SetA）')
  })

  /** 验证进入页签后才请求实例列表与发布配置。 */
  it('点进去才拉实例与已保存的配置', async () => {
    const read = vi
      .spyOn(hvac, 'getModelPublication')
      .mockResolvedValue(publication())
    await openTab()
    expect(opcua.listInstances).toHaveBeenCalled()
    expect(read).toHaveBeenCalledWith('m1', expect.any(AbortSignal))
  })

  /** 验证全部组合已绑定时展示完成进度。 */
  it('绑齐时把「已绑几个」说出来', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    const wrapper = await openTab()
    expect(wrapper.text()).toContain('2 / 2 个组合已绑')
    expect(wrapper.text()).not.toContain('绑齐之前不会自动下发')
  })

  /** 验证存在未绑定组合时明确提示不会自动下发。 */
  it('⚠ 没绑齐必须明说「不会自动下发」，不能只在后端静默跳过', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(
      publication({
        is_fully_bound: false,
        unbound_set_keys: ['K11+K12'],
        set_bindings: [
          {
            set_key: 'K11',
            node_id: NODE_A,
            identifier: 'SetA',
            is_serving: true,
          },
        ],
      }),
    )
    const wrapper = await openTab()
    expect(wrapper.text()).toContain('1 / 2 个组合已绑')
    expect(wrapper.text()).toContain('绑齐之前不会自动下发')
  })

  /** 验证未配置发布绑定时展示空表单而非错误。 */
  it('还没配过时不报错，只是一份空表单', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockRejectedValue(
      new BizError(41625, 'not configured', 404, 'trace'),
    )
    const wrapper = await openTab()
    expect(wrapper.text()).toContain('尚未下发')
    expect(wrapper.text()).not.toContain('not configured')
  })

  /** 验证读取配置的其他错误如实提示给用户。 */
  it('⚠ 读配置的其他失败照实报错，不许冒充「没配过」', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockRejectedValue(
      new BizError(50001, '平台暂时不可用', 500, 'trace'),
    )
    const wrapper = await openTab()
    expect(wrapper.text()).toContain('平台暂时不可用')
  })

  /** 验证配置读取未确认时禁用保存操作。 */
  it.each([
    new BizError(50001, '发布配置暂时不可用', 503, 'trace'),
    new BizError(40401, '路由或模型不存在', 404, 'trace'),
  ])('配置读取未确认时，即便有草稿也不能保存', async (failure) => {
    vi.spyOn(hvac, 'getModelPublication').mockRejectedValue(failure)
    const put = vi
      .spyOn(hvac, 'putModelPublication')
      .mockResolvedValue(publication())
    const { controller, wrapper } = await openPublication()

    controller.selectInstance(publication().opcua_instance_id)
    await flushPromises()

    expect(await controller.save()).toBe(false)
    expect(put).not.toHaveBeenCalled()
    const saveButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '保存绑定')
    expect(saveButton?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain(failure.message)
  })

  /** 验证重读配置失败后保留旧展示并阻止未确认保存。 */
  it('曾读过的配置在重读失败后继续展示，保存先等待确认', async () => {
    vi.spyOn(hvac, 'getModelPublication')
      .mockResolvedValueOnce(publication())
      .mockRejectedValueOnce(
        new BizError(50001, '发布配置暂时不可用', 503, 'trace'),
      )
    const put = vi
      .spyOn(hvac, 'putModelPublication')
      .mockResolvedValue(publication())
    const { controller } = await openPublication()

    await controller.load()
    expect(controller.saved.value?.recommendation_node_id).toBe(
      publication().recommendation_node_id,
    )
    controller.setEnabled(!controller.draft.value.isEnabled)

    expect(await controller.save()).toBe(false)
    expect(put).not.toHaveBeenCalled()
  })

  /** 验证重新读取成功后恢复既有配置并允许修改保存。 */
  it('重读后恢复既有推荐点，修改后才允许保存', async () => {
    const read = vi
      .spyOn(hvac, 'getModelPublication')
      .mockRejectedValueOnce(
        new BizError(50001, '发布配置暂时不可用', 503, 'trace'),
      )
      .mockResolvedValueOnce(publication())
    const put = vi
      .spyOn(hvac, 'putModelPublication')
      .mockResolvedValue(publication())
    const { controller, wrapper } = await openPublication()
    const retry = wrapper
      .findAll('button')
      .find((button) => button.text() === '重新读取绑定')
    expect(retry).toBeDefined()
    await retry?.trigger('click')
    await flushPromises()

    expect(controller.draft.value.recommendationNodeId).toBe(
      publication().recommendation_node_id,
    )
    controller.setEnabled(!controller.draft.value.isEnabled)
    expect(await controller.save()).toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
    expect(put).toHaveBeenCalledWith(
      'm1',
      expect.objectContaining({
        recommendation_node_id: publication().recommendation_node_id,
      }),
    )
  })

  /** 验证确认未配置状态后允许首次保存绑定。 */
  it('专用未配置 404 确认后可以首次保存绑定', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockRejectedValue(
      new BizError(41625, '还没有配置', 404, 'trace'),
    )
    const put = vi
      .spyOn(hvac, 'putModelPublication')
      .mockResolvedValue(publication())
    const { controller } = await openPublication()

    controller.selectInstance(publication().opcua_instance_id)
    expect(await controller.save()).toBe(true)
    expect(put).toHaveBeenCalledOnce()
  })

  /** 验证最近一次下发失败时展示失败原因。 */
  it('上一拍失败时把原因摆出来', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(
      publication({
        last_status: 'failed',
        last_error: '2 个点位没写进去：SetA（节点已被删除）',
      }),
    )
    const wrapper = await openTab()
    expect(wrapper.text()).toContain('下发失败')
    expect(wrapper.text()).toContain('节点已被删除')
  })

  /** 验证失效的服务组合绑定独立分组展示。 */
  it('落空的绑定单列一段并标出来，不悄悄消失', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(
      publication({
        set_bindings: [
          {
            set_key: 'K99',
            node_id: 'gone',
            identifier: 'Old',
            is_serving: false,
          },
        ],
      }),
    )
    const wrapper = await openTab()
    expect(wrapper.text()).toContain('已失效的绑定')
    expect(wrapper.text()).toContain('K99')
  })

  /** 验证关联实例未运行时提示警告。 */
  it('实例没在跑时警告——下发会整条失败', async () => {
    const stopped = instancePage()
    stopped.items = stopped.items.map((item) => ({
      ...item,
      is_running: false,
    }))
    vi.spyOn(opcua, 'listInstances').mockResolvedValue(stopped)
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    const wrapper = await openTab()
    expect(wrapper.text()).toContain('OPC UA 实例未运行')
  })

  /** 验证手动触发即时下发需经危险二次确认后才写入并展示回执。 */
  it('立刻下发一次：先危险确认，取消不发，确认后逐点位摆出写进去的值', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    const publish = vi
      .spyOn(hvac, 'publishModelNow')
      .mockResolvedValue(publishResult())
    const wrapper = await openTab()
    const button = wrapper
      .findAll('button')
      .find((node) => node.text() === '立刻下发一次')
    await button?.trigger('click')
    await flushPromises()
    expect(useConfirm().pending.value).toMatchObject({
      danger: true,
      title: '立刻下发预测结果',
      message: '将立即向已绑定的 OPC UA 实例点位写入当前预测推荐值，是否继续？',
      confirmText: '立刻下发',
    })
    useConfirm().resolve(false)
    await flushPromises()
    expect(publish).not.toHaveBeenCalled()

    await button?.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(publish).toHaveBeenCalledWith('m1')
    expect(wrapper.text()).toContain('12.4')
    expect(wrapper.text()).toContain('区域推荐')
  })

  /** 验证下发结果区说明特殊值与零值含义差异。 */
  it('⚠ 结果区要讲清 -1 不是 0——0 是「多半一开机就达标」', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    vi.spyOn(hvac, 'publishModelNow').mockResolvedValue(publishResult())
    const wrapper = await openTab()
    const button = wrapper
      .findAll('button')
      .find((node) => node.text() === '立刻下发一次')
    await button?.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(wrapper.text()).toContain('-1')
    expect(wrapper.text()).toContain('一开机就达标')
  })

  /** 验证未全部绑定时禁用即时下发按钮。 */
  it('没绑齐时按不了「立刻下发一次」', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(
      publication({ is_fully_bound: false }),
    )
    const wrapper = await openTab()
    const button = wrapper
      .findAll('button')
      .find((node) => node.text() === '立刻下发一次')
    expect(button?.attributes('disabled')).toBeDefined()
  })

  /** 验证下发后重读失败时保留当前已加载配置。 */
  it('⚠ 下发成功后重读配置失败，保留手上那份而不是清成「没配过」', async () => {
    vi.spyOn(hvac, 'getModelPublication')
      .mockResolvedValueOnce(publication())
      .mockRejectedValueOnce(new BizError(50301, '暂时不可用', 503, 'trace'))
    vi.spyOn(hvac, 'publishModelNow').mockResolvedValue(publishResult())
    const wrapper = await openTab()
    const button = wrapper
      .findAll('button')
      .find((node) => node.text() === '立刻下发一次')
    await button?.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(wrapper.text()).not.toContain('尚未下发')
    const unbind = wrapper
      .findAll('button')
      .find((node) => node.text() === '解绑')
    expect(unbind?.attributes('disabled')).toBeUndefined()
  })

  /** 验证切换页签往返时保留未保存草稿且不重复请求。 */
  it('⚠ 切走再切回来不丢未保存的改动，也不重读配置', async () => {
    const read = vi
      .spyOn(hvac, 'getModelPublication')
      .mockResolvedValue(publication())
    const wrapper = await openTab()
    const toggle = wrapper.find('[role="switch"]')
    await toggle.trigger('click')
    await flushPromises()
    const before = toggle.attributes('aria-checked')
    /**
     * 按标签查找页签按钮。
     * @param label 页签名称
     */
    const tabButton = (label: string) =>
      wrapper.findAll('button').find((node) => node.text() === label)
    await tabButton('评估')?.trigger('click')
    await flushPromises()
    await tabButton('点位绑定')?.trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="switch"]').attributes('aria-checked')).toBe(
      before,
    )
    expect(read).toHaveBeenCalledTimes(1)
  })

  /** 验证解绑操作采用危险样式并需确认后执行。 */
  it('⚠ 解绑先确认，取消就不删；按钮是危险色', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    const remove = vi
      .spyOn(hvac, 'deleteModelPublication')
      .mockResolvedValue(undefined)
    const wrapper = await openTab()
    const unbind = wrapper
      .findAllComponents(DtButton)
      .find((node) => node.text() === '解绑')
    expect(unbind?.props('intent')).toBe('danger')
    await unbind?.trigger('click')
    await flushPromises()
    useConfirm().resolve(false)
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
    await unbind?.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(remove).toHaveBeenCalledTimes(1)
  })

  /** 验证无成功训练产物时提示原因并禁用即时下发。 */
  it('⚠ 模型还没有训练成功的产物时说清下发写的是占位值，并按不了「立刻下发一次」', async () => {
    vi.mocked(hvac.getAcModel).mockResolvedValue(
      model({ status: 'failed', trained_at: null }),
    )
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    const wrapper = await openTab()
    expect(wrapper.text()).toContain('尚未训练成功')
    const button = wrapper
      .findAll('button')
      .find((node) => node.text() === '立刻下发一次')
    expect(button?.attributes('disabled')).toBeDefined()
  })

  /** 验证切换模型后旧模型的在途保存响应不污染当前状态。 */
  it('切换模型重置后，旧模型在途保存或下发回执不污染新模型绑定状态', async () => {
    const currentId = ref('m1')
    const currentModel = ref(model({ id: 'm1' }))
    vi.spyOn(hvac, 'getModelPublication')
      .mockResolvedValueOnce(publication({ model_id: 'm1' }))
      .mockResolvedValueOnce(
        publication({
          model_id: 'm2',
          recommendation_node_id: null,
          recommendation_identifier: null,
          set_bindings: [],
          is_fully_bound: false,
        }),
      )
    let resolvePut: ((value: AcModelPublication) => void) | undefined
    vi.spyOn(hvac, 'putModelPublication').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePut = resolve
        }),
    )

    const scope = effectScope()
    onTestFinished(() => scope.stop())
    const controller = scope.run(() =>
      usePublication(
        () => currentId.value,
        () => currentModel.value,
      ),
    )
    if (controller === undefined) throw new Error('发布配置页签未初始化')
    await controller.load()
    controller.setEnabled(false)
    const staleSave = controller.save()

    currentId.value = 'm2'
    currentModel.value = model({ id: 'm2' })
    controller.reset()
    await controller.load()

    resolvePut?.(publication({ model_id: 'm1', is_enabled: false }))
    expect(await staleSave).toBe(false)
    expect(controller.saved.value?.model_id).toBe('m2')
    expect(controller.saved.value?.recommendation_node_id).toBeNull()
  })

  /** 验证下发进行中时禁用并拦截并发保存与解绑操作。 */
  it('下发在途时阻止并发保存与解绑，保存与解绑按钮同步禁用', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    let resolvePublish: ((value: ModelPublishResult) => void) | undefined
    vi.spyOn(hvac, 'publishModelNow').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePublish = resolve
        }),
    )
    const putSpy = vi
      .spyOn(hvac, 'putModelPublication')
      .mockResolvedValue(publication())
    const delSpy = vi
      .spyOn(hvac, 'deleteModelPublication')
      .mockResolvedValue(undefined)

    const { controller, wrapper } = await openPublication()
    controller.setEnabled(false)
    await flushPromises()

    const pendingPublish = controller.publishNow()
    await flushPromises()

    /**
     * 按文本查找操作按钮。
     * @param label 按钮显示文本
     */
    const button = (label: string) =>
      wrapper.findAll('button').find((node) => node.text() === label)
    expect(button('保存绑定')?.attributes('disabled')).toBeDefined()
    expect(button('解绑')?.attributes('disabled')).toBeDefined()
    expect(await controller.save()).toBe(false)
    expect(await controller.unbind()).toBe(false)
    expect(putSpy).not.toHaveBeenCalled()
    expect(delSpy).not.toHaveBeenCalled()

    resolvePublish?.(publishResult())
    await pendingPublish
    await flushPromises()
  })

  /** 验证保存绑定与立刻下发按钮使用统一的按钮加载态呈现忙碌反馈。 */
  it('保存绑定与立刻下发在途时均展示按钮加载态且不手插额外旋转图标', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    let resolvePut: ((value: AcModelPublication) => void) | undefined
    vi.spyOn(hvac, 'putModelPublication').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePut = resolve
        }),
    )
    let resolvePublish: ((value: ModelPublishResult) => void) | undefined
    vi.spyOn(hvac, 'publishModelNow').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePublish = resolve
        }),
    )

    const { controller, wrapper } = await openPublication()
    /**
     * 按文本查找 DtButton 组件包装器。
     * @param label 按钮显示文本
     */
    const actionButton = (label: string) =>
      wrapper
        .findAllComponents(DtButton)
        .find((node) => node.text().trim() === label)

    controller.setEnabled(false)
    await flushPromises()
    await actionButton('保存绑定')?.trigger('click')
    await flushPromises()
    expect(actionButton('保存绑定')?.props('loading')).toBe(true)
    expect(actionButton('保存绑定')?.attributes('aria-busy')).toBe('true')
    resolvePut?.(publication({ is_enabled: false }))
    await flushPromises()
    expect(actionButton('保存绑定')?.props('loading')).toBe(false)

    const publishButton = actionButton('立刻下发一次')
    await publishButton?.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(publishButton?.props('loading')).toBe(true)
    expect(publishButton?.attributes('aria-busy')).toBe('true')
    expect(publishButton?.find('.dt-spinner').exists()).toBe(false)
    resolvePublish?.(publishResult())
    await flushPromises()
    expect(publishButton?.props('loading')).toBe(false)
  })

  /** 验证下发或解绑确认期间切换模型重置后不再执行旧模型操作。 */
  it('确认期间重置模型状态时放弃立刻下发与解绑', async () => {
    vi.spyOn(hvac, 'getModelPublication').mockResolvedValue(publication())
    const publish = vi
      .spyOn(hvac, 'publishModelNow')
      .mockResolvedValue(publishResult())
    const remove = vi
      .spyOn(hvac, 'deleteModelPublication')
      .mockResolvedValue(undefined)
    const { controller, wrapper } = await openPublication()

    const publishButton = wrapper
      .findAllComponents(DtButton)
      .find((node) => node.text().trim() === '立刻下发一次')
    await publishButton?.trigger('click')
    await flushPromises()
    controller.reset()
    useConfirm().resolve(true)
    await flushPromises()
    expect(publish).not.toHaveBeenCalled()

    await controller.load()
    await flushPromises()
    const unbindButton = wrapper
      .findAllComponents(DtButton)
      .find((node) => node.text().trim() === '解绑')
    await unbindButton?.trigger('click')
    await flushPromises()
    controller.reset()
    useConfirm().resolve(true)
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
  })
})
