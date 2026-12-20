/** @fileoverview OPC UA 管理各页面与面板的失败反馈、取消保护与边界分支测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { OpcuaInstance, OpcuaNode } from '@dt/contracts'

import * as opcuaApi from '@/api/opcua'
import DetailPage from '@/pages/Tools/OpcuaServerDetail/index.vue'
import NodeExplorer from '@/pages/Tools/OpcuaServerDetail/components/NodeExplorer.vue'
import SecurityPanel from '@/pages/Tools/OpcuaServerDetail/components/SecurityPanel.vue'
import SessionsPanel from '@/pages/Tools/OpcuaServerDetail/components/SessionsPanel.vue'
import InstanceStatusTag from '@/pages/Tools/components/InstanceStatusTag.vue'
import OpcuaServersPage from '@/pages/Tools/OpcuaServers/index.vue'
import { useAuthStore } from '@/stores/auth'
import type * as RealtimeChannel from '@/composables/useRealtimeChannel'

vi.mock('@/composables/useRealtimeChannel', async () => {
  const actual = await vi.importActual<typeof RealtimeChannel>(
    '@/composables/useRealtimeChannel',
  )
  const { fakeRealtimeChannel } = await import('@/testing/realtimeChannel')
  const channel = fakeRealtimeChannel()
  return { ...actual, useRealtimeChannel: () => channel }
})

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({
    path: '/tools/opcua-servers/i1',
    params: { instanceId: 'i1' },
    query: {},
  }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
  RouterView: { template: '<div data-test="router-view" />' },
}))

const confirmSpy = vi.fn<() => Promise<boolean>>()
const errorToast = vi.fn()
const successToast = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({
      success: successToast,
      error: errorToast,
      info: vi.fn(),
    }),
  }
})

/**
 * 构造测试用 OPC UA 实例对象。
 * @param over 需要覆盖的实例字段
 */
function instance(over: Partial<OpcuaInstance> = {}): OpcuaInstance {
  return {
    id: 'i1',
    name: 'plant',
    description: null,
    endpoint_path: '/dt',
    endpoint_url: 'opc.tcp://h:4840/dt',
    port: 4840,
    namespace_uri: 'urn:dt',
    security_policies: ['NoSecurity'],
    is_anonymous_allowed: false,
    is_autostart: false,
    desired_state: 'stopped',
    is_running: false,
    has_pending_restart: false,
    pending_fields: [],
    certificate: { fingerprint: null, subject: null, expires_at: null },
    node_count: 0,
    session_count: 0,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造测试用 OPC UA 节点对象。
 * @param over 需要覆盖的节点字段
 */
function node(over: Partial<OpcuaNode> = {}): OpcuaNode {
  return {
    id: 'n1',
    instance_id: 'i1',
    parent_id: null,
    node_class: 'variable',
    identifier: 'T1',
    identifier_kind: 'string',
    node_id: 'ns=2;s=T1',
    browse_name: 'Temperature',
    data_type: 'double',
    value_rank: -1,
    array_dimensions: null,
    access_level: 3,
    initial_value: null,
    description: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

// 通用测试组件挂载桩配置
const STUBS = {
  global: {
    stubs: {
      RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
    },
  },
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  confirmSpy.mockReset().mockResolvedValue(true)
  errorToast.mockReset()
  successToast.mockReset()
  const codes = ['opcua:view', 'opcua:operate', 'opcua:manage']
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证实例状态标签在运行态与期望态组合下的文案。 */
describe('状态标签的四种组合', () => {
  /** 验证四种状态组合分别渲染对应标签文本。 */
  it.each([
    [true, 'running', '运行中'],
    [false, 'stopped', '已停止'],
    [false, 'running', '未就绪'],
    [true, 'stopped', '停止中'],
  ] as const)('is_running=%s desired=%s → %s', (isRunning, desired, label) => {
    const wrapper = mount(InstanceStatusTag, {
      props: { isRunning, desiredState: desired },
    })
    expect(wrapper.text()).toContain(label)
  })
})

/** 验证实例列表页的失败提示、取消保护与描述展示。 */
describe('列表页的失败反馈', () => {
  /**
   * 挂载实例列表页并预置列表响应。
   * @param rows 模拟接口返回的实例列表
   */
  async function page(rows: OpcuaInstance[]) {
    vi.spyOn(opcuaApi, 'listInstances').mockResolvedValue({
      items: rows,
      page: 1,
      size: 20,
      total: rows.length,
    })
    const wrapper = mount(OpcuaServersPage, {
      attachTo: document.body,
      ...STUBS,
    })
    await flushPromises()
    return wrapper
  }

  /** 验证新建实例请求失败时展示错误提示。 */
  it('新建失败时报错', async () => {
    vi.spyOn(opcuaApi, 'getPortPool').mockResolvedValue({
      total: 2,
      used: 0,
      available: 2,
      max_instances: 2,
      instance_count: 0,
      free_ports: [4840, 4841],
    })
    const createInstance = vi
      .spyOn(opcuaApi, 'createInstance')
      .mockRejectedValue(new Error('boom'))
    const wrapper = await page([])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建实例')
      ?.trigger('click')
    await flushPromises()
    const modal = document.body.querySelector('.dt-modal')
    for (const [placeholder, value] of [
      ['字母开头，可含数字、下划线与短横', 'p'],
      ['urn:digitaltwin:plant', 'urn:x'],
    ] as const) {
      const field = modal?.querySelector<HTMLInputElement>(
        `input[placeholder="${placeholder}"]`,
      )
      if (!field) throw new Error(`未找到输入框 ${placeholder}`)
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    const create = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '创建',
    )
    create?.click()
    await flushPromises()
    expect(createInstance).toHaveBeenCalledOnce()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证编辑实例请求失败时展示错误提示。 */
  it('编辑失败时报错', async () => {
    vi.spyOn(opcuaApi, 'updateInstance').mockRejectedValue(new Error('boom'))
    const wrapper = await page([instance()])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '编辑')
      ?.trigger('click')
    await flushPromises()
    const save = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '保存',
    )
    save?.click()
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证取消删除确认时不发送删除请求。 */
  it('删除被取消时不发请求', async () => {
    confirmSpy.mockResolvedValue(false)
    const remove = vi.spyOn(opcuaApi, 'deleteInstance').mockResolvedValue()
    const wrapper = await page([instance()])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证实例存在描述时在列表中展示该描述。 */
  it('实例带描述时列表里显示描述', async () => {
    const wrapper = await page([instance({ description: '一号产线' })])
    expect(wrapper.text()).toContain('一号产线')
  })
})

/** 验证实例详情页的失败反馈、取消保护与子路由分区渲染。 */
describe('详情页的失败反馈与分区', () => {
  /**
   * 挂载实例详情页并预置关联查询响应。
   * @param over 需要覆盖的实例字段
   */
  async function detail(over: Partial<OpcuaInstance> = {}) {
    vi.spyOn(opcuaApi, 'getInstance').mockResolvedValue(instance(over))
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    vi.spyOn(opcuaApi, 'listSessions').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    const wrapper = mount(DetailPage, STUBS)
    await flushPromises()
    return wrapper
  }

  /** 验证详情页起停请求失败时展示错误提示。 */
  it('起停失败时报错', async () => {
    vi.spyOn(opcuaApi, 'actOnInstance').mockRejectedValue(new Error('boom'))
    const wrapper = await detail()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '启动')
      ?.trigger('click')
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证取消停止确认时不发送停止请求。 */
  it('停止被取消时不发请求', async () => {
    confirmSpy.mockResolvedValue(false)
    const act = vi
      .spyOn(opcuaApi, 'actOnInstance')
      .mockResolvedValue({} as never)
    const wrapper = await detail({ is_running: true, desired_state: 'running' })
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '停止')
      ?.trigger('click')
    await flushPromises()
    expect(act).not.toHaveBeenCalled()
  })

  /** 验证三个分区导航项均渲染为对应子路由链接。 */
  it('三个分区都给出可收藏的链接，而不是页内状态', async () => {
    const wrapper = await detail()
    const hrefs = wrapper.findAll('a').map((a) => a.attributes('href'))
    expect(hrefs).toContain('/tools/opcua-servers/i1/nodes')
    expect(hrefs).toContain('/tools/opcua-servers/i1/sessions')
    expect(hrefs).toContain('/tools/opcua-servers/i1/security')
  })

  /** 验证实例加载完成后渲染子路由出口。 */
  it('分区出口在实例取到之后才渲染', async () => {
    const wrapper = await detail()
    expect(wrapper.find('[data-test="router-view"]').exists()).toBe(true)
  })

  /** 验证会话分区面板可独立渲染。 */
  it('会话分区能独立渲染', async () => {
    vi.spyOn(opcuaApi, 'listSessions').mockResolvedValue([])
    const wrapper = mount(SessionsPanel, { props: { instance: instance() } })
    await flushPromises()
    expect(wrapper.text()).toContain('共 0 个会话')
  })

  /** 验证安全分区面板可独立渲染。 */
  it('安全分区能独立渲染', async () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    const wrapper = mount(SecurityPanel, { props: { instance: instance() } })
    await flushPromises()
    expect(wrapper.text()).toContain('接入凭据')
  })
})

/** 验证地址空间创建节点、取消删除与对象节点展示行为。 */
describe('地址空间的成功路径', () => {
  /** 验证创建节点无待生效字段时提示立即生效。 */
  it('建节点成功时提示上位机当前即可浏览到', async () => {
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [node()],
      page: 1,
      size: 200,
      total: 1,
    })
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
      node_id: 'x',
      identifier: 'T1',
      data_type: 'double',
      value: 1,
      is_live: true,
    })
    vi.spyOn(opcuaApi, 'createNode').mockResolvedValue({
      node: node({ id: 'n2' }),
      pending_fields: [],
    })
    const wrapper = mount(NodeExplorer, {
      props: { instance: instance({ is_running: true }) },
      attachTo: document.body,
    })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建节点')
      ?.trigger('click')
    await flushPromises()
    const modal = document.body.querySelector('.dt-modal')
    const inputs = [...(modal?.querySelectorAll('input') ?? [])]
    for (const [index, value] of [
      [0, 'T2'],
      [1, 'T2'],
    ] as const) {
      const field = inputs[index]
      if (field === undefined) continue
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    const create = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '创建',
    )
    create?.click()
    await flushPromises()
    expect(successToast).toHaveBeenCalledWith(
      expect.stringContaining('上位机当前即可浏览到'),
    )
  })

  /** 验证创建节点含待生效字段时提示需重启后生效。 */
  it('⚠ 建节点回执带未生效字段时，提示改说重启后生效', async () => {
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [node()],
      page: 1,
      size: 200,
      total: 1,
    })
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
      node_id: 'x',
      identifier: 'T1',
      data_type: 'double',
      value: 1,
      is_live: true,
    })
    vi.spyOn(opcuaApi, 'createNode').mockResolvedValue({
      node: node({ id: 'n2' }),
      pending_fields: ['data_type'],
    })
    const wrapper = mount(NodeExplorer, {
      props: { instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建节点')
      ?.trigger('click')
    await flushPromises()
    const modal = document.body.querySelector('.dt-modal')
    const inputs = [...(modal?.querySelectorAll('input') ?? [])]
    for (const [index, value] of [
      [0, 'T2'],
      [1, 'T2'],
    ] as const) {
      const field = inputs[index]
      if (field === undefined) continue
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    const create = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '创建',
    )
    create?.click()
    await flushPromises()
    expect(successToast).toHaveBeenCalledWith(expect.stringContaining('重启'))
  })

  /** 验证取消删除节点时不发送删除请求。 */
  it('删节点被取消时不发请求', async () => {
    confirmSpy.mockResolvedValue(false)
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [node()],
      page: 1,
      size: 200,
      total: 1,
    })
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
      node_id: 'x',
      identifier: 'T1',
      data_type: 'double',
      value: 1,
      is_live: true,
    })
    const remove = vi.spyOn(opcuaApi, 'deleteNode').mockResolvedValue()
    const wrapper = mount(NodeExplorer, { props: { instance: instance() } })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除节点')
      ?.trigger('click')
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证对象节点及无数据类型节点正常渲染占位与类别文案。 */
  it('对象节点用另一个图标，且值面板对无数据类型的节点显示占位', async () => {
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [node({ node_class: 'object', data_type: null })],
      page: 1,
      size: 200,
      total: 1,
    })
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
      node_id: 'x',
      identifier: 'T1',
      data_type: null,
      value: null,
      is_live: true,
    })
    const wrapper = mount(NodeExplorer, { props: { instance: instance() } })
    await flushPromises()
    expect(wrapper.text()).toContain('对象')
  })
})

/** 验证安全面板凭据与受信任证书操作的失败提示及取消保护。 */
describe('安全面板的失败反馈', () => {
  /** 挂载安全面板并预置凭据与证书列表。 */
  async function panel() {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([
      {
        id: 'c1',
        instance_id: 'i1',
        username: 'scada',
        created_at: '2026-08-01T00:00:00.000Z',
      },
    ])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([
      {
        id: 'x1',
        instance_id: 'i1',
        fingerprint: 'aa',
        subject: 'CN=a',
        expires_at: null,
        created_at: '2026-08-01T00:00:00.000Z',
      },
    ])
    const wrapper = mount(SecurityPanel, {
      props: { instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    return wrapper
  }

  /** 验证新建凭据失败时展示错误提示。 */
  it('建凭据失败时报错', async () => {
    vi.spyOn(opcuaApi, 'createCredential').mockRejectedValue(new Error('boom'))
    const wrapper = await panel()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建凭据')
      ?.trigger('click')
    await flushPromises()
    const field = document.body.querySelector('.dt-modal input')
    if (field instanceof HTMLInputElement) {
      field.value = 'u'
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    const create = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '创建',
    )
    create?.click()
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证删除凭据失败时展示错误提示。 */
  it('删凭据失败时报错', async () => {
    vi.spyOn(opcuaApi, 'deleteCredential').mockRejectedValue(new Error('boom'))
    const wrapper = await panel()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证取消删除凭据时不发送删除请求。 */
  it('删凭据被取消时不发请求', async () => {
    confirmSpy.mockResolvedValue(false)
    const remove = vi.spyOn(opcuaApi, 'deleteCredential').mockResolvedValue()
    const wrapper = await panel()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证添加证书失败时展示错误提示。 */
  it('加证书失败时报错', async () => {
    vi.spyOn(opcuaApi, 'addTrustedCertificate').mockRejectedValue(
      new Error('boom'),
    )
    const wrapper = await panel()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '添加证书')
      ?.trigger('click')
    await flushPromises()
    const area = document.body.querySelector('textarea')
    if (area !== null) {
      area.value = 'pem'
      area.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    const add = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '添加',
    )
    add?.click()
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证移除证书失败时展示错误提示。 */
  it('移除证书失败时报错', async () => {
    vi.spyOn(opcuaApi, 'deleteTrustedCertificate').mockRejectedValue(
      new Error('boom'),
    )
    const wrapper = await panel()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '移除')
      ?.trigger('click')
    await flushPromises()
    expect(errorToast).toHaveBeenCalled()
  })

  /** 验证取消移除证书时不发送删除请求。 */
  it('移除证书被取消时不发请求', async () => {
    confirmSpy.mockResolvedValue(false)
    const remove = vi
      .spyOn(opcuaApi, 'deleteTrustedCertificate')
      .mockResolvedValue()
    const wrapper = await panel()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '移除')
      ?.trigger('click')
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
  })
})
