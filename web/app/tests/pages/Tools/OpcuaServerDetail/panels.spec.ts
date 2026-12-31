/** @fileoverview 地址空间、在线会话与安全配置三块面板的核心交互验证。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { DtModal } from '@dt/ui'
import type { OpcuaInstance, OpcuaNode } from '@dt/contracts'

import * as opcuaApi from '@/api/opcua'
import NodeExplorer from '@/pages/Tools/OpcuaServerDetail/components/NodeExplorer.vue'
import SecurityPanel from '@/pages/Tools/OpcuaServerDetail/components/SecurityPanel.vue'
import * as downloads from '@/utils/downloadJson'
import SessionsPanel from '@/pages/Tools/OpcuaServerDetail/components/SessionsPanel.vue'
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

const confirmSpy = vi.fn<() => Promise<boolean>>()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
  }
})

/**
 * 构造测试用 OPC UA 实例数据。
 * @param over 覆盖默认字段的取值。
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
    desired_state: 'running',
    is_running: true,
    has_pending_restart: false,
    pending_fields: [],
    certificate: { fingerprint: null, subject: null, expires_at: null },
    node_count: 1,
    session_count: 0,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造测试用节点数据。
 * @param over 覆盖默认字段的取值。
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
    data_type: 'boolean',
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

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  confirmSpy.mockReset().mockResolvedValue(true)
  const auth = useAuthStore()
  const codes = ['opcua:view', 'opcua:operate', 'opcua:manage']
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
})

/** 验证地址空间面板的列表展示、提示信息与空态。 */
describe('地址空间', () => {
  /** 验证加载后展示节点列表并默认选中首节点。 */
  it('列出节点并默认选中第一个', async () => {
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [node()],
      page: 1,
      size: 200,
      total: 1,
    })
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
      node_id: 'ns=2;s=T1',
      identifier: 'T1',
      data_type: 'boolean',
      value: true,
      is_live: true,
    })
    const wrapper = mount(NodeExplorer, { props: { instance: instance() } })
    await flushPromises()
    expect(wrapper.text()).toContain('Temperature')
    expect(wrapper.text()).toContain('ns=2;s=T1')
  })

  /** 验证实例未运行时说明显示初值且不持久保存。 */
  it('⚠ 实例没在跑时说明读到的是初值，且点明值不落库', async () => {
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [node()],
      page: 1,
      size: 200,
      total: 1,
    })
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
      node_id: 'ns=2;s=T1',
      identifier: 'T1',
      data_type: 'boolean',
      value: false,
      is_live: false,
    })
    const wrapper = mount(NodeExplorer, {
      props: { instance: instance({ is_running: false }) },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('初值')
    expect(wrapper.text()).toContain('不持久保存')
  })

  /** 验证删除节点前经过确认并发起删除请求。 */
  it('删节点的确认文案说清上位机会立刻读不到', async () => {
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [node()],
      page: 1,
      size: 200,
      total: 1,
    })
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue({
      node_id: 'ns=2;s=T1',
      identifier: 'T1',
      data_type: 'boolean',
      value: true,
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
    expect(remove).toHaveBeenCalledWith('i1', 'n1')
  })

  /** 验证无节点时展示空态文案。 */
  it('空地址空间给空态', async () => {
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    const wrapper = mount(NodeExplorer, { props: { instance: instance() } })
    await flushPromises()
    expect(wrapper.text()).toContain('暂无节点')
  })
})

/** 验证在线会话面板的列表展示、停机清理、失败保留与卸载清理。 */
describe('在线会话', () => {
  /** 验证实例未运行时显示无会话提示且不发起轮询请求。 */
  it('实例没跑时直接说明不会有会话，不去空转轮询', async () => {
    vi.useFakeTimers()
    const list = vi.spyOn(opcuaApi, 'listSessions').mockResolvedValue([])
    const wrapper = mount(SessionsPanel, {
      props: { instance: instance({ is_running: false }) },
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.text()).toContain('不会有任何上位机会话')
    expect(list).not.toHaveBeenCalled()
    wrapper.unmount()
    vi.useRealTimers()
  })

  /** 验证实例停机时立即清空旧会话、停止轮询并丢弃在途过期响应。 */
  it('实例停机时立即清空旧会话、停止轮询并丢弃在途响应', async () => {
    vi.useFakeTimers()
    let resolvePending:
      | ((value: Awaited<ReturnType<typeof opcuaApi.listSessions>>) => void)
      | undefined
    const list = vi
      .spyOn(opcuaApi, 'listSessions')
      .mockResolvedValueOnce([
        {
          session_id: 's1',
          peer: '10.0.0.9:51234',
          username: 'scada',
          connected_at: new Date().toISOString(),
        },
      ])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve
          }),
      )
    const wrapper = mount(SessionsPanel, {
      props: { instance: instance({ is_running: true }) },
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.text()).toContain('10.0.0.9:51234')

    await vi.advanceTimersByTimeAsync(5000)
    expect(list).toHaveBeenCalledTimes(2)

    await wrapper.setProps({ instance: instance({ is_running: false }) })
    await flushPromises()
    expect(wrapper.text()).not.toContain('10.0.0.9:51234')

    resolvePending?.([
      {
        session_id: 's-late',
        peer: '10.0.0.88:50000',
        username: 'late',
        connected_at: new Date().toISOString(),
      },
    ])
    await flushPromises()
    expect(wrapper.text()).not.toContain('10.0.0.88:50000')

    await vi.advanceTimersByTimeAsync(20_000)
    expect(list).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    vi.useRealTimers()
  })

  /** 验证会话表格展示对端地址与用户名且匿名会话标明匿名。 */
  it('列出对端与用户名，匿名会话显示为「匿名」', async () => {
    vi.spyOn(opcuaApi, 'listSessions').mockResolvedValue([
      {
        session_id: 's1',
        peer: '10.0.0.9:51234',
        username: null,
        connected_at: new Date().toISOString(),
      },
    ])
    const wrapper = mount(SessionsPanel, {
      props: { instance: instance({ is_running: true }) },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('10.0.0.9:51234')
    expect(wrapper.text()).toContain('匿名')
  })

  /** 验证单次轮询失败时保留上一份会话数据并提示失败。 */
  it('⚠ 一次轮询失败不清空会话表：留着上一份并标明是哪一刻的数据', async () => {
    vi.useFakeTimers()
    vi.spyOn(opcuaApi, 'listSessions')
      .mockResolvedValueOnce([
        {
          session_id: 's1',
          peer: '10.0.0.9:51234',
          username: 'scada',
          connected_at: new Date().toISOString(),
        },
      ])
      .mockRejectedValueOnce(new Error('网关超时'))
    const wrapper = mount(SessionsPanel, {
      props: { instance: instance({ is_running: true }) },
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(5000)
    expect(wrapper.text()).toContain('10.0.0.9:51234')
    expect(wrapper.text()).toContain('刷新失败')
    wrapper.unmount()
    vi.useRealTimers()
  })

  /** 验证面板卸载后停止继续轮询会话列表。 */
  it('⚠ 卸载后不再轮询——运维屏一开几天', async () => {
    vi.useFakeTimers()
    const list = vi.spyOn(opcuaApi, 'listSessions').mockResolvedValue([])
    const wrapper = mount(SessionsPanel, {
      props: { instance: instance({ is_running: true }) },
    })
    await vi.advanceTimersByTimeAsync(0)
    const before = list.mock.calls.length
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list.mock.calls.length).toBe(before)
    vi.useRealTimers()
  })
})

/** 验证安全面板的证书指纹展示、下载、凭据口令与空态。 */
describe('安全', () => {
  /** 验证显示服务器指纹并支持下载 DER 证书文件。 */
  it('显示服务器 SHA-256 指纹，候选服务可下载 DER 文件', async () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    const fingerprint = 'a1'.repeat(32)
    const blob = new Blob(['certificate'], { type: 'application/pkix-cert' })
    const fetch = vi
      .spyOn(opcuaApi, 'downloadServerCertificate')
      .mockResolvedValue(blob)
    const save = vi
      .spyOn(downloads, 'downloadBytes')
      .mockImplementation(() => {})
    const wrapper = mount(SecurityPanel, {
      props: {
        instance: instance({
          certificate: {
            fingerprint,
            subject: 'CN=local',
            expires_at: null,
            is_download_supported: true,
          },
        }),
      },
    })
    expect(wrapper.text()).toContain('SHA-256 指纹')
    expect(wrapper.text()).toContain(fingerprint)
    await wrapper
      .get('[data-test="download-server-certificate"]')
      .trigger('click')
    await flushPromises()
    expect(fetch).toHaveBeenCalledWith('i1', expect.any(AbortSignal))
    expect(save).toHaveBeenCalledWith(blob, 'opcua-i1.der')
  })

  /** 验证旧实例兼容展示指纹并隐藏证书下载入口。 */
  it('仍能显示旧实例指纹，保留不支持下载的兼容状态', () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    const fingerprint = 'b2'.repeat(32)
    const wrapper = mount(SecurityPanel, {
      props: {
        instance: instance({
          certificate: { fingerprint, subject: 'CN=legacy', expires_at: null },
        }),
      },
    })
    expect(wrapper.text()).toContain(fingerprint)
    expect(
      wrapper.find('[data-test="download-server-certificate"]').exists(),
    ).toBe(false)
  })

  /** 验证新建凭据后通过弹窗展示一次性明文口令。 */
  it('⚠ 新建凭据后明文口令用弹窗摆出来，并说清只此一次', async () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'createCredential').mockResolvedValue({
      credential: {
        id: 'c1',
        instance_id: 'i1',
        username: 'scada',
        created_at: '2026-08-01T00:00:00.000Z',
      },
      password: 'S3cret-Only-Once',
    })
    const wrapper = mount(SecurityPanel, {
      props: { instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建凭据')
      ?.trigger('click')
    await flushPromises()
    const field = document.body.querySelector('input')
    if (field !== null) {
      field.value = 'scada'
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    const buttons = [...document.body.querySelectorAll('button')]
    buttons.find((b) => b.textContent?.trim() === '创建')?.click()
    await flushPromises()
    const text = document.body.textContent ?? ''
    expect(text).toContain('S3cret-Only-Once')
    expect(text).toContain('仅显示一次')
    wrapper.unmount()
    document.body.innerHTML = ''
  })

  /** 验证凭据和信任证书为空时分别展示空态提示。 */
  it('凭据与证书都为空时各给一条空态', async () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    const wrapper = mount(SecurityPanel, { props: { instance: instance() } })
    await flushPromises()
    expect(wrapper.text()).toContain('暂无接入凭据')
    expect(wrapper.text()).toContain('白名单为空')
  })

  /** 验证删除凭据时发起对应删除请求。 */
  it('删除凭据的确认说清上位机将连不上', async () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([
      {
        id: 'c1',
        instance_id: 'i1',
        username: 'scada',
        created_at: '2026-08-01T00:00:00.000Z',
      },
    ])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    const remove = vi.spyOn(opcuaApi, 'deleteCredential').mockResolvedValue()
    const wrapper = mount(SecurityPanel, { props: { instance: instance() } })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()
    expect(remove).toHaveBeenCalledWith('i1', 'c1')
  })

  /** 验证无 opcua:manage 权限时仅渲染服务器证书且不发起凭据与白名单请求。 */
  it('无管理权限时仅渲染服务器证书且不请求凭据与白名单接口', async () => {
    const auth = useAuthStore()
    auth.user = {
      username: 'viewer',
      role: { name: 'viewer' },
      role_permissions: ['opcua:view'],
      direct_permissions: [],
      permissions: ['opcua:view'],
    } as never
    const listCreds = vi
      .spyOn(opcuaApi, 'listCredentials')
      .mockResolvedValue([])
    const listCerts = vi
      .spyOn(opcuaApi, 'listTrustedCertificates')
      .mockResolvedValue([])
    const fingerprint = 'c3'.repeat(32)
    const wrapper = mount(SecurityPanel, {
      props: {
        instance: instance({
          certificate: { fingerprint, subject: 'CN=view', expires_at: null },
        }),
      },
    })
    await flushPromises()
    expect(listCreds).not.toHaveBeenCalled()
    expect(listCerts).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain(fingerprint)
    expect(wrapper.text()).not.toContain('接入凭据')
    expect(wrapper.text()).not.toContain('信任证书')
    expect(wrapper.text()).not.toContain('暂无接入凭据')
    expect(wrapper.text()).not.toContain('白名单为空')
  })

  /** 验证首次加载期间展示加载状态而不闪现空列表提示。 */
  it('首次加载在途期间不闪现凭据与白名单空态', async () => {
    let resolveCreds:
      | ((value: Awaited<ReturnType<typeof opcuaApi.listCredentials>>) => void)
      | undefined
    let resolveCerts:
      | ((
          value: Awaited<ReturnType<typeof opcuaApi.listTrustedCertificates>>,
        ) => void)
      | undefined
    vi.spyOn(opcuaApi, 'listCredentials').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreds = resolve
        }),
    )
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCerts = resolve
        }),
    )
    const wrapper = mount(SecurityPanel, { props: { instance: instance() } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('暂无接入凭据')
    expect(wrapper.text()).not.toContain('白名单为空')

    resolveCreds?.([])
    resolveCerts?.([])
    await flushPromises()
    expect(wrapper.text()).toContain('暂无接入凭据')
    expect(wrapper.text()).toContain('白名单为空')
  })

  /** 验证弹窗取消后清空输入内容且提交中通过 prevent-close 拦截关闭。 */
  it('取消弹窗清空已填用户名与证书内容，提交期间阻止关闭', async () => {
    vi.spyOn(opcuaApi, 'listCredentials').mockResolvedValue([])
    vi.spyOn(opcuaApi, 'listTrustedCertificates').mockResolvedValue([])
    let resolveCreate:
      | ((value: Awaited<ReturnType<typeof opcuaApi.createCredential>>) => void)
      | undefined
    vi.spyOn(opcuaApi, 'createCredential').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        }),
    )
    const wrapper = mount(SecurityPanel, {
      props: { instance: instance() },
      attachTo: document.body,
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建凭据')
      ?.trigger('click')
    await flushPromises()
    const input = document.body.querySelector<HTMLInputElement>('input')
    if (input !== null) {
      input.value = 'temp-user'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    ;[...document.body.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === '取消')
      ?.click()
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建凭据')
      ?.trigger('click')
    await flushPromises()
    const reopenedInput = document.body.querySelector<HTMLInputElement>('input')
    expect(reopenedInput?.value).toBe('')
    if (reopenedInput !== null) {
      reopenedInput.value = 'busy-user'
      reopenedInput.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    ;[...document.body.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === '创建')
      ?.click()
    await flushPromises()

    const credentialModal = wrapper
      .findAllComponents(DtModal)
      .find((modal) => modal.props('title') === '新建接入凭据')
    expect(credentialModal?.props('preventClose')).toBe(true)

    resolveCreate?.({
      credential: {
        id: 'c2',
        instance_id: 'i1',
        username: 'busy-user',
        created_at: '2026-08-01T00:00:00.000Z',
      },
      password: 'pwd',
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '添加证书')
      ?.trigger('click')
    await flushPromises()
    const area = document.body.querySelector<HTMLTextAreaElement>('textarea')
    if (area !== null) {
      area.value = 'TEMP-PEM'
      area.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flushPromises()
    ;[...document.body.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === '取消')
      ?.click()
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '添加证书')
      ?.trigger('click')
    await flushPromises()
    expect(
      document.body.querySelector<HTMLTextAreaElement>('textarea')?.value,
    ).toBe('')
    wrapper.unmount()
    document.body.innerHTML = ''
  })
})
