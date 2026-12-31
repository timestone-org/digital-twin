/** @fileoverview OPC UA 实例详情页的字段展示、待重启提示、起停确认与错误重试验证。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { OpcuaInstance } from '@dt/contracts'

import * as opcuaApi from '@/api/opcua'
import DetailPage from '@/pages/Tools/OpcuaServerDetail/index.vue'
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

vi.mock('vue-router', () => {
  const section = {
    props: ['instance'],
    emits: ['configuration-changed'],
    template: `<button data-test="router-view" @click="$emit('configuration-changed')">
      完成节点配置更新
    </button>`,
  }
  return {
    useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
    useRoute: () => ({
      path: '/tools/opcua-servers/i1',
      params: { instanceId: 'i1' },
      query: {},
    }),
    RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
    RouterView: {
      setup: () => ({ section }),
      template: '<slot :Component="section" />',
    },
  }
})

/** 确认弹窗请求参数。 */
interface ConfirmAsk {
  title: string
  message: string
  confirmText?: string
  danger?: boolean
}
const confirmSpy = vi.fn<(request: ConfirmAsk) => Promise<boolean>>()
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
    endpoint_path: '/digitaltwin',
    endpoint_url: 'opc.tcp://host:4840/digitaltwin',
    port: 4840,
    namespace_uri: 'urn:dt:plant',
    security_policies: ['Basic256Sha256_SignAndEncrypt'],
    is_anonymous_allowed: false,
    is_autostart: false,
    desired_state: 'stopped',
    is_running: false,
    has_pending_restart: false,
    pending_fields: [],
    certificate: {
      fingerprint: 'ab:cd',
      subject: 'CN=plant',
      expires_at: '2027-01-01T00:00:00.000Z',
    },
    node_count: 0,
    session_count: 0,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 挂载实例详情页并预设接口响应。
 * @param over 覆盖默认实例字段的取值。
 */
async function render(over: Partial<OpcuaInstance> = {}): Promise<VueWrapper> {
  vi.spyOn(opcuaApi, 'getInstance').mockResolvedValue(instance(over))
  vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
    items: [],
    page: 1,
    size: 200,
    total: 0,
  })
  const wrapper = mount(DetailPage, {
    global: {
      stubs: {
        RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
      },
    },
  })
  await flushPromises()
  return wrapper
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  confirmSpy.mockReset().mockResolvedValue(true)
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: ['opcua:view', 'opcua:operate', 'opcua:manage'],
    direct_permissions: [],
    permissions: ['opcua:view', 'opcua:operate', 'opcua:manage'],
  } as never
  auth.accessToken = 'token'
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证详情页基础信息、待重启字段、匿名与证书状态展示。 */
describe('详情页', () => {
  /** 验证页面展示实例名称、端点与安全策略。 */
  it('铺出名称、端点与安全策略', async () => {
    const text = (await render()).text()
    expect(text).toContain('plant')
    expect(text).toContain('opc.tcp://host:4840/digitaltwin')
    expect(text).toContain('Basic256Sha256_SignAndEncrypt')
  })

  /** 验证顶栏提供返回 OPC UA 服务端列表的入口。 */
  it('顶栏提供返回服务端列表的导航入口', async () => {
    const wrapper = await render()
    const back = wrapper.find('header a[href="/tools/opcua-servers"]')
    expect(back.exists()).toBe(true)
  })

  /** 验证待重启生效的字段逐项列出。 */
  it('⚠ 未生效的字段逐个列出来，不许只说一句「有改动」', async () => {
    const text = (
      await render({
        is_running: true,
        has_pending_restart: true,
        pending_fields: ['name', 'security_policies', 'namespace_uri'],
      })
    ).text()
    expect(text).toContain('实例名称')
    expect(text).toContain('安全策略')
    expect(text).toContain('命名空间 URI')
    expect(text).toContain('重启')
  })

  /** 验证节点配置变更后刷新实例并显示未生效提示。 */
  it('更新节点配置后刷新实例，即使没有待重启的实例字段也显示提示', async () => {
    const wrapper = await render({ is_running: true, desired_state: 'running' })
    vi.mocked(opcuaApi.getInstance).mockResolvedValue(
      instance({ is_running: true, has_pending_restart: true }),
    )
    await wrapper.get('[data-test="router-view"]').trigger('click')
    await flushPromises()
    expect(opcuaApi.getInstance).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('配置已保存但尚未生效')
  })

  /** 验证无待重启字段时不显示未生效提示。 */
  it('没有未生效字段时不出那条提示', async () => {
    expect((await render()).text()).not.toContain('尚未生效')
  })

  /** 验证允许匿名访问时给出明确标注。 */
  it('允许匿名时明确标出来——那是个安全相关的取值', async () => {
    const text = (await render({ is_anonymous_allowed: true })).text()
    expect(text).toContain('允许匿名')
  })

  /** 验证缺少证书时提示自签机制及私钥不入库。 */
  it('还没有证书时提示会自签，并说明私钥不入库', async () => {
    const text = (
      await render({
        certificate: { fingerprint: null, subject: null, expires_at: null },
      })
    ).text()
    expect(text).toContain('自签')
    expect(text).toContain('不入库')
  })
})

/** 验证实例启动、停止与重启交互及确认策略。 */
describe('起停', () => {
  /** 验证起停后保留子路由内容并原地刷新实例数据。 */
  it('起停之后分区内容原地刷新，不整块卸载重挂', async () => {
    vi.spyOn(opcuaApi, 'actOnInstance').mockResolvedValue({} as never)
    const wrapper = await render({ is_running: true, desired_state: 'running' })
    const before = wrapper.find('[data-test="router-view"]').element
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '重启')
      ?.trigger('click')
    await flushPromises()
    expect(opcuaApi.getInstance).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-test="router-view"]').element).toBe(before)
  })

  /** 验证确认文案包含实例名称且在途点击不重复下发。 */
  it('确认文案点名实例；请求在途时再点不重复下发', async () => {
    const act = vi
      .spyOn(opcuaApi, 'actOnInstance')
      .mockResolvedValue({} as never)
    const wrapper = await render({ is_running: true, desired_state: 'running' })
    const restart = wrapper.findAll('button').find((b) => b.text() === '重启')
    await restart?.trigger('click')
    await restart?.trigger('click')
    await flushPromises()
    expect(confirmSpy.mock.calls[0]?.[0]?.message).toContain('「plant」')
    expect(act).toHaveBeenCalledTimes(1)
  })

  /** 验证停止前弹确认并显示当前会话数量。 */
  it('停止先确认并报出会话数', async () => {
    const act = vi
      .spyOn(opcuaApi, 'actOnInstance')
      .mockResolvedValue({} as never)
    const wrapper = await render({
      is_running: true,
      desired_state: 'running',
      session_count: 4,
    })
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '停止')
      ?.trigger('click')
    await flushPromises()
    expect(confirmSpy.mock.calls[0]?.[0]?.message).toContain('4')
    expect(act).toHaveBeenCalledWith('i1', 'stop')
  })

  /** 验证重启前弹确认并提示将断开现有会话。 */
  it('重启同样要确认——它一样会断开全部会话', async () => {
    vi.spyOn(opcuaApi, 'actOnInstance').mockResolvedValue({} as never)
    const wrapper = await render({ is_running: true, desired_state: 'running' })
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '重启')
      ?.trigger('click')
    await flushPromises()
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(confirmSpy.mock.calls[0]?.[0]?.message).toContain('断开')
  })

  /** 验证启动操作无需确认直接下发。 */
  it('启动不弹确认', async () => {
    const act = vi
      .spyOn(opcuaApi, 'actOnInstance')
      .mockResolvedValue({} as never)
    const wrapper = await render()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '启动')
      ?.trigger('click')
    await flushPromises()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(act).toHaveBeenCalledWith('i1', 'start')
  })
})

/** 验证实例加载失败时的错误展示。 */
describe('取实例失败', () => {
  /** 验证请求失败时显示重试入口。 */
  it('给出错误与重试入口，而不是空白页', async () => {
    vi.spyOn(opcuaApi, 'getInstance').mockRejectedValue(new Error('boom'))
    vi.spyOn(opcuaApi, 'listNodes').mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    const wrapper = mount(DetailPage, {
      global: {
        stubs: {
          RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
        },
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('重试')
  })
})
