/** @fileoverview OPC UA 实例列表页展示、起停确认、权限可见性与防重复提交测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { OpcuaInstance } from '@dt/contracts'

import * as opcuaApi from '@/api/opcua'
import OpcuaServersPage from '@/pages/Tools/OpcuaServers/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/tools/opcua-servers', query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

/** 确认弹窗请求参数类型。 */
interface ConfirmAsk {
  title: string
  message: string
  confirmText?: string
  danger?: boolean
}
const confirmSpy = vi.fn<(request: ConfirmAsk) => Promise<boolean>>()
const toastSuccess = vi.fn<(message: string) => void>()
const toastError = vi.fn<(message: string) => void>()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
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
    certificate: { fingerprint: null, subject: null, expires_at: null },
    node_count: 3,
    session_count: 0,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 写入指定权限集合的登录用户状态。
 * @param permissions 赋予当前测试用户的权限码列表
 */
function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  } as never
  auth.accessToken = 'token'
}

/**
 * 使用指定实例列表渲染实例列表页。
 * @param rows 模拟接口返回的实例列表
 */
async function render(rows: OpcuaInstance[]): Promise<VueWrapper> {
  vi.spyOn(opcuaApi, 'listInstances').mockResolvedValue({
    items: rows,
    page: 1,
    size: 20,
    total: rows.length,
  })
  const wrapper = mount(OpcuaServersPage, {
    global: {
      stubs: { RouterLink: { props: ['to'], template: '<a><slot /></a>' } },
    },
  })
  await flushPromises()
  return wrapper
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  confirmSpy.mockReset().mockResolvedValue(true)
  toastSuccess.mockReset()
  toastError.mockReset()
  signIn(['opcua:view', 'opcua:operate', 'opcua:manage'])
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证实例列表状态展示、待重启提示与空态。 */
describe('实例列表', () => {
  /** 验证列表展示实例名称、端点地址与端口。 */
  it('列出名称、端点与端口', async () => {
    const text = (await render([instance()])).text()
    expect(text).toContain('plant')
    expect(text).toContain('opc.tcp://host:4840/digitaltwin')
    expect(text).toContain('4840')
  })

  /** 验证运行中与已停止状态分别展示对应文案。 */
  it('运行中与已停止分别成一档', async () => {
    const stopped = (await render([instance()])).text()
    expect(stopped).toContain('已停止')
    const running = (
      await render([instance({ is_running: true, desired_state: 'running' })])
    ).text()
    expect(running).toContain('运行中')
  })

  /** 验证期望运行但未实际运行时显示未就绪状态。 */
  it('⚠ 意图与实况不符时不许显示成运行中', async () => {
    const text = (
      await render([instance({ is_running: false, desired_state: 'running' })])
    ).text()
    expect(text).toContain('未就绪')
    expect(text).not.toContain('运行中')
  })

  /** 验证待重启生效在行内与页顶汇总同时提示。 */
  it('待重启生效要既在行上标记、也在页顶汇总', async () => {
    const text = (
      await render([
        instance({
          has_pending_restart: true,
          pending_fields: ['security_policies'],
        }),
      ])
    ).text()
    expect(text).toContain('待重启生效')
    expect(text).toContain('未生效的改动')
  })

  /** 验证无待生效改动时不显示顶部汇总提示。 */
  it('没有待生效改动时不出那条提示', async () => {
    expect((await render([instance()])).text()).not.toContain('未生效的改动')
  })

  /** 验证启用自启的实例展示自启标记。 */
  it('自启的实例有标记', async () => {
    const text = (await render([instance({ is_autostart: true })])).text()
    expect(text).toContain('自启')
  })

  /** 验证空列表时展示空态计数文案。 */
  it('空列表给空态而不是空白', async () => {
    expect((await render([])).text()).toContain('共 0 个实例')
  })
})

/** 验证实例启动、停止与确认弹窗交互。 */
describe('起停', () => {
  /** 验证启动实例不弹出确认直接发送指令。 */
  it('启动不打断任何人，所以不弹确认', async () => {
    const act = vi
      .spyOn(opcuaApi, 'actOnInstance')
      .mockResolvedValue({} as never)
    const wrapper = await render([instance()])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '启动')
      ?.trigger('click')
    await flushPromises()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(act).toHaveBeenCalledWith('i1', 'start')
  })

  /** 验证停止实例先确认并在文案中说明受影响会话数。 */
  it('⚠ 停止必须先确认，且文案报出会被断开的会话数', async () => {
    const act = vi
      .spyOn(opcuaApi, 'actOnInstance')
      .mockResolvedValue({} as never)
    const wrapper = await render([
      instance({
        is_running: true,
        desired_state: 'running',
        session_count: 7,
      }),
    ])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '停止')
      ?.trigger('click')
    await flushPromises()
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    const asked = confirmSpy.mock.calls[0]?.[0]
    expect(asked?.message).toContain('7')
    expect(asked?.message).toContain('断开')
    expect(act).toHaveBeenCalledWith('i1', 'stop')
  })

  /** 验证取消停止确认时不发送停止请求。 */
  it('确认被取消时什么都不做', async () => {
    confirmSpy.mockResolvedValue(false)
    const act = vi
      .spyOn(opcuaApi, 'actOnInstance')
      .mockResolvedValue({} as never)
    const wrapper = await render([
      instance({ is_running: true, desired_state: 'running' }),
    ])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '停止')
      ?.trigger('click')
    await flushPromises()
    expect(act).not.toHaveBeenCalled()
  })
})

/** 验证删除实例前的确认提示内容。 */
describe('删除', () => {
  /** 验证删除确认文案提示关联节点数量与端口回收。 */
  it('确认文案说清会连带删掉节点与凭据、端口退回池中', async () => {
    vi.spyOn(opcuaApi, 'deleteInstance').mockResolvedValue()
    const wrapper = await render([instance({ node_count: 12 })])
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '删除')
      ?.trigger('click')
    await flushPromises()
    const asked = confirmSpy.mock.calls[0]?.[0]
    expect(asked?.message).toContain('12')
    expect(asked?.message).toContain('端口')
  })
})

/** 验证按权限码控制列表页操作按钮可见性。 */
describe('闸 3 只决定看不看得见', () => {
  /** 验证仅具备查看权限时隐藏变更与起停按钮。 */
  it('只有 view 时不出新建、编辑、删除与起停', async () => {
    signIn(['opcua:view'])
    const wrapper = await render([instance()])
    const labels = wrapper.findAll('button').map((b) => b.text())
    expect(labels).not.toContain('新建实例')
    expect(labels).not.toContain('编辑')
    expect(labels).not.toContain('删除')
    expect(labels).not.toContain('启动')
  })

  /** 验证具备操作权限时显示起停但隐藏编辑按钮。 */
  it('有 operate 能起停但改不了配置', async () => {
    signIn(['opcua:view', 'opcua:operate'])
    const wrapper = await render([instance()])
    const labels = wrapper.findAll('button').map((b) => b.text())
    expect(labels).toContain('启动')
    expect(labels).not.toContain('编辑')
  })
})

/** 验证一键复制端点地址功能与结果提示。 */
describe('一键复制端点地址', () => {
  /** 验证复制端点成功与失败时均给出对应提示。 */
  it('点击复制按钮将 opc.tcp 端点写入剪贴板并提示结果', async () => {
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const wrapper = await render([instance()])
    await wrapper.get('[data-test="copy-endpoint"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('opc.tcp://host:4840/digitaltwin')
    expect(toastSuccess).toHaveBeenCalledWith('已复制端点地址')

    await wrapper.get('[data-test="copy-endpoint"]').trigger('click')
    await flushPromises()
    expect(toastError).toHaveBeenCalledWith('复制失败，请手动复制端点地址')
  })
})

/** 验证新建实例提交期间的防重复提交保护。 */
describe('新建实例防重复提交', () => {
  /** 验证创建请求进行中禁用重复点击且只发一次请求。 */
  it('创建实例在途时按钮进入加载态，连续点击只发一次创建请求', async () => {
    vi.spyOn(opcuaApi, 'getPortPool').mockResolvedValue({
      total: 10,
      used: 1,
      available: 9,
      instance_count: 1,
      max_instances: 10,
      free_ports: [4841],
    })
    vi.spyOn(opcuaApi, 'listInstances').mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    let resolveCreate: ((value: OpcuaInstance) => void) | undefined
    const createSpy = vi.spyOn(opcuaApi, 'createInstance').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        }),
    )

    const wrapper = mount(OpcuaServersPage, {
      attachTo: document.body,
      global: {
        stubs: {
          RouterLink: { props: ['to'], template: '<a><slot /></a>' },
          Teleport: true,
        },
      },
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((b) => b.text() === '新建实例')
      ?.trigger('click')
    await flushPromises()

    const nameInput = wrapper.find(
      'input[placeholder="字母开头，可含数字、下划线与短横"]',
    )
    await nameInput.setValue('plant_a')
    await flushPromises()

    /** 查找弹窗内的创建提交按钮。 */
    const submitBtn = () =>
      wrapper.findAll('button').find((b) => b.text() === '创建')
    await submitBtn()?.trigger('click')
    await flushPromises()

    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(submitBtn()?.attributes('disabled')).toBeDefined()

    await submitBtn()?.trigger('click')
    await flushPromises()
    expect(createSpy).toHaveBeenCalledTimes(1)

    resolveCreate?.(instance({ id: 'i-new', name: 'plant_a' }))
    await flushPromises()
    expect(toastSuccess).toHaveBeenCalledWith('实例已创建')
  })
})
