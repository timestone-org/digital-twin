/** @fileoverview 协议页面的真实路由切换、筛选、固定协议表单与旧链接兼容。 */
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { CollectProtocol, CollectSource, Page } from '@dt/contracts'
import { DtFilePicker } from '@dt/ui'

import { BizError } from '@/api/client'
import * as collect from '@/api/collect'
import { useAuthStore } from '@/stores/auth'
import { activeSurface } from '@/features/ai/surfaces'
import { setAiPorts, __resetAiPorts } from '@/features/ai/ports'
import ImportPointsDialog from '@/pages/Collect/components/ImportPointsDialog.vue'
import OpcuaPage from '@/pages/Collect/Opcua/index.vue'
import ModbusPage from '@/pages/Collect/ModbusTcp/index.vue'
import S7Page from '@/pages/Collect/S7/index.vue'
import HttpPage from '@/pages/Collect/Http/index.vue'
import { protocolLabel } from '@/features/collect/protocols'

const subscribe = vi.fn(() => vi.fn())
vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({ isConnected: ref(false), subscribe }),
}))

// 各采集协议页面的路由、标题与示例端点配置
const CASES = [
  {
    protocol: 'opcua',
    path: '/collect/opcua',
    title: 'OPC UA 采集',
    endpoint: 'opc.tcp://host:4840',
  },
  {
    protocol: 'modbus_tcp',
    path: '/collect/modbus-tcp',
    title: 'Modbus TCP 采集',
    endpoint: 'modbus.tcp://host:502',
  },
  {
    protocol: 's7',
    path: '/collect/s7',
    title: '西门子 S7 采集',
    endpoint: 's7://192.168.10.20:102',
  },
  {
    protocol: 'http',
    path: '/collect/http',
    title: 'HTTP / HTTPS 采集',
    endpoint: 'https://api.example.com/metrics',
  },
] satisfies {
  protocol: CollectProtocol
  path: string
  title: string
  endpoint: string
}[]

/**
 * 构造测试用数据源对象。
 * @param protocol 数据源协议类型
 * @param id 数据源标识
 */
function source(
  protocol: CollectProtocol,
  id: string = protocol,
): CollectSource {
  return {
    id,
    protocol,
    name: `${id} 数据源`,
    code: id,
    description: null,
    endpoint:
      protocol === 'opcua'
        ? 'opc.tcp://host:4840'
        : protocol === 'http'
          ? 'https://api.example.com/metrics'
          : protocol === 's7'
            ? 's7://192.168.10.20:102'
            : 'modbus.tcp://host:502',
    username: null,
    has_credential: false,
    options_json: {},
    read_mode: protocol === 'opcua' ? 'subscribe' : 'poll',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 0,
    live_point_limit: 0,
    runtime: {
      state: 'online',
      point_count: 0,
      error_category: null,
      error_detail: null,
      leader_instance: null,
      updated_at: null,
    },
    created_at: '2026-10-15T00:00:00Z',
    updated_at: '2026-10-15T00:00:00Z',
  }
}

/**
 * 包装数据源分页响应对象。
 * @param items 当前页数据源列表
 * @param total 匹配总数
 */
function page(
  items: CollectSource[],
  total = items.length,
): Page<CollectSource> {
  return { items, total, page: 1, size: 100 }
}

/**
 * 设置当前登录操作员与权限列表。
 * @param permissions 赋予用户的权限标识列表
 */
function signIn(
  permissions = ['collect:view', 'collect:manage', 'collect:operate'],
): void {
  const auth = useAuthStore()
  auth.accessToken = 'token'
  auth.user = {
    id: 'user',
    username: 'operator',
    email: 'operator@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: '2026-10-15T00:00:00Z',
    updated_at: '2026-10-15T00:00:00Z',
    role: {
      id: 'role',
      name: 'operator',
      description: null,
      is_builtin: false,
    },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  }
}

/**
 * 按指定路由挂载协议采集页面并等待初始化完成。
 * @param path 初始路由地址
 */
async function render(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/collect/opcua', component: OpcuaPage },
      { path: '/collect/modbus-tcp', component: ModbusPage },
      { path: '/collect/s7', component: S7Page },
      { path: '/collect/http', component: HttpPage },
      { path: '/:pathMatch(.*)*', component: { render: () => null } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(
    defineComponent({ components: { RouterView }, template: '<RouterView />' }),
    {
      attachTo: document.body,
      global: { plugins: [router], stubs: { Teleport: true } },
    },
  )
  await flushPromises()
  return { wrapper, router }
}

/**
 * 点击页面中文本完全匹配的按钮并等待渲染刷新。
 * @param wrapper 已挂载的页面包装器
 * @param text 目标按钮文本
 */
async function click(wrapper: VueWrapper, text: string): Promise<void> {
  const button = wrapper.findAll('button').find((one) => one.text() === text)
  if (button === undefined) throw new Error(`没有按钮 ${text}`)
  await button.trigger('click')
  await flushPromises()
}

/** 创建可由外部手动兑现的延迟 Promise 句柄。 */
function deferred<T>() {
  let resolve: ((value: T) => void) | undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return {
    promise,
    resolve: (value: T) => {
      if (resolve === undefined) throw new Error('deferred 尚未初始化')
      resolve(value)
    },
  }
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  setActivePinia(createPinia())
  signIn()
  subscribe.mockClear()
  vi.spyOn(collect, 'listSources').mockImplementation((query) =>
    Promise.resolve(
      page(
        CASES.filter((one) => one.protocol === query?.protocol).map((one) =>
          source(one.protocol),
        ),
      ),
    ),
  )
  vi.spyOn(collect, 'getSource').mockRejectedValue(
    new BizError(41101, '不存在', 404, 'trace'),
  )
  vi.spyOn(collect, 'listPoints').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 20,
  })
})
afterEach(() => {
  __resetAiPorts()
  vi.restoreAllMocks()
  vi.useRealTimers()
  localStorage.clear()
})

/** 协议页面路由隔离、证书入口、助手挂载与协议专属能力。 */
describe('协议页面隔离', () => {
  /** 验证仅 OPC UA 协议且具备管理权限时展示客户端证书入口。 */
  it.each(CASES)(
    '$title 按协议和管理权限显示客户端证书入口',
    async ({ protocol, path }) => {
      const { wrapper } = await render(path)
      const button = '[data-test="open-client-certificate"]'
      expect(wrapper.find(button).exists()).toBe(protocol === 'opcua')
      signIn(['collect:view', 'collect:operate'])
      await flushPromises()
      expect(wrapper.find(button).exists()).toBe(false)
    },
  )

  /** 验证启用加密源缺少证书时打开证书创建入口并等待用户确认。 */
  it('连接已停用的加密源缺少证书时直接打开创建入口并等待用户操作', async () => {
    const disabled = {
      ...source('opcua'),
      is_enabled: false,
      options_json: {
        security_mode: 'SignAndEncrypt',
        security_policy: 'Basic256Sha256',
        server_certificate_sha256: 'c'.repeat(64),
      },
    }
    vi.mocked(collect.listSources).mockResolvedValue(page([disabled]))
    vi.spyOn(collect, 'readOpcuaClientCertificate').mockResolvedValue(null)
    const issue = vi.spyOn(collect, 'createOpcuaClientCertificate')
    const update = vi
      .spyOn(collect, 'updateSource')
      .mockRejectedValue(new BizError(41118, '请先创建客户端证书', 409, 'test'))
    const { wrapper } = await render('/collect/opcua')
    await click(wrapper, '连接')
    expect(update).toHaveBeenCalledExactlyOnceWith(disabled.id, {
      is_enabled: true,
    })
    expect(
      wrapper.find('[data-test="create-client-certificate"]').exists(),
    ).toBe(true)
    expect(issue).not.toHaveBeenCalled()
  })

  /** 验证无数据源时仍可从顶栏手动创建客户端证书。 */
  it('未配置任何数据源时仍可在顶栏手动创建证书', async () => {
    vi.mocked(collect.listSources).mockResolvedValue(page([]))
    const read = vi
      .spyOn(collect, 'readOpcuaClientCertificate')
      .mockResolvedValue(null)
    const { wrapper } = await render('/collect/opcua')
    expect(read).not.toHaveBeenCalled()
    await click(wrapper, '客户端证书')
    expect(wrapper.text()).toContain('尚未创建客户端证书')
    expect(wrapper.text()).toContain('创建客户端证书')
    expect(wrapper.text()).not.toContain('下载 DER 证书')
  })

  /** 验证具备权限时可从各协议页进入只读助手工作面。 */
  it.each(CASES)(
    '$title 从当前协议进入只读助手',
    async ({ path, protocol }) => {
      signIn(['collect:view', 'assistant:use'])
      setAiPorts({
        probe: () =>
          Promise.resolve({
            is_model_enabled: true,
            skills: [],
            models: [],
            default_model_id: '',
            default_effort: '',
            attachment_suffixes: [],
          }),
      })
      const { wrapper } = await render(path)
      expect(wrapper.find('button[aria-label="打开 AI 助手"]').exists()).toBe(
        true,
      )
      expect(activeSurface()?.tools).toEqual([])
      expect(activeSurface()?.snapshot()).toMatchObject({
        selected_source: { protocol },
      })
    },
  )

  /** 验证无助手权限时不挂载助手工作面。 */
  it('无助手权限的采集账号不会挂载助手工作面', async () => {
    signIn(['collect:view'])
    const { wrapper } = await render('/collect/opcua')
    expect(wrapper.find('button[aria-label="打开 AI 助手"]').exists()).toBe(
      false,
    )
    expect(activeSurface()?.kind).not.toBe('collect-source')
  })

  /** 验证带尾斜杠或不同大小写的路径仍加载对应协议数据源。 */
  it.each(
    CASES.flatMap((one) => [
      { ...one, path: `${one.path}/` },
      { ...one, path: one.path.toUpperCase() },
    ]),
  )('$path 首航仍加载匹配协议的数据源', async ({ protocol, path }) => {
    vi.mocked(collect.listSources).mockResolvedValue(
      page([source(protocol), source(protocol, 'second')]),
    )
    const { wrapper, router } = await render(path)
    expect(collect.listSources).toHaveBeenCalledWith(
      expect.objectContaining({ protocol }),
    )
    expect(router.currentRoute.value.query.source).toBe(protocol)
    expect(wrapper.get('[data-test="active-source-name"]').text()).toBe(
      `${protocol} 数据源`,
    )
    await wrapper.get('[title="second 数据源"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.source).toBe('second')
    await router.push({ query: { source: protocol } })
    await flushPromises()
    expect(wrapper.get('[data-test="active-source-name"]').text()).toBe(
      `${protocol} 数据源`,
    )
  })

  /** 验证各协议页仅查询本协议数据源并展示对应功能入口。 */
  it.each(CASES)(
    '$title 只查询本协议并显示对应点位功能',
    async ({ protocol, path, title }) => {
      const { wrapper, router } = await render(path)
      expect(wrapper.find('h1').text()).toBe(title)
      expect(collect.listSources).toHaveBeenCalledWith({
        protocol,
        page: 1,
        size: 100,
        q: undefined,
      })
      expect(wrapper.find('main aside').text()).toContain(`${protocol} 数据源`)
      for (const other of CASES.filter((one) => one.protocol !== protocol)) {
        expect(wrapper.find('main aside').text()).not.toContain(
          `${other.protocol} 数据源`,
        )
      }
      expect(router.currentRoute.value.query.source).toBe(protocol)
      expect(collect.listPoints).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: protocol }),
        expect.any(AbortSignal),
      )
      expect(wrapper.text().includes('浏览并导入点位')).toBe(
        protocol === 'opcua',
      )
      expect(wrapper.text().includes('从 JSON 生成点位')).toBe(
        protocol === 'http',
      )
      expect(wrapper.text().includes('从 DB 块批量生成')).toBe(
        protocol === 's7',
      )
      if (protocol !== 'opcua')
        expect(wrapper.find('main').text()).not.toContain('浏览树')
    },
  )

  /** 验证新建表单锁定当前协议并应用安全默认值。 */
  it.each(CASES)(
    '$title 的新建表单固定协议并保留安全默认值',
    async ({ protocol, path, endpoint }) => {
      const create = vi
        .spyOn(collect, 'createSource')
        .mockResolvedValue(source(protocol))
      const { wrapper } = await render(path)
      await click(wrapper, '新增数据源')
      /** 获取当前打开的对话框包装器。 */
      const dialog = () => wrapper.get('[role="dialog"]')
      expect(dialog().text()).toContain(`协议：${protocolLabel(protocol)}`)
      await dialog().get('input[placeholder^="如："]').setValue('新数据源')
      await dialog()
        .get('input[placeholder="如：plant1_plc"]')
        .setValue('new_source')
      await dialog().get(`input[placeholder="${endpoint}"]`).setValue(endpoint)
      const submit = dialog()
        .findAll('button')
        .find((one) => one.text() === '创建')
      expect(submit).toBeDefined()
      await submit?.trigger('click')
      await flushPromises()
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          protocol,
          read_mode: protocol === 'opcua' ? 'subscribe' : 'poll',
          is_enabled: protocol !== 'modbus_tcp' && protocol !== 's7',
        }),
      )
      if (protocol === 'http')
        expect(create).toHaveBeenCalledWith(
          expect.objectContaining({
            options_json: expect.objectContaining({
              method: 'GET',
              auth_type: 'none',
            }),
          }),
        )
    },
  )

  /** 验证各协议页空态展示对应的单一创建引导。 */
  it.each(CASES)(
    '$title 的空态只展示单一引导页并创建当前协议的数据源',
    async ({ path, title }) => {
      vi.mocked(collect.listSources).mockResolvedValue(page([]))
      const { wrapper } = await render(path)
      const protocolName = title.replace(' 采集', '')
      expect(wrapper.find('main').text()).toContain(
        `暂无 ${protocolName} 数据源`,
      )
      expect(wrapper.find('main').text()).toContain(
        `新增 ${protocolName} 数据源`,
      )
      expect(wrapper.find('main').text()).not.toContain('选择一个数据源')
    },
  )

  /** 验证只读账号在各协议页均隐藏写操作入口。 */
  it.each(CASES)(
    '$title 的只读账号没有新增、编辑和 JSON 导入入口',
    async ({ path }) => {
      signIn(['collect:view'])
      const { wrapper } = await render(path)
      expect(wrapper.findAll('button').map((one) => one.text())).not.toContain(
        '新增数据源',
      )
      expect(wrapper.find('button[aria-label="编辑"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('从 JSON 生成点位')
    },
  )

  /** 验证查找、翻页与定时刷新保持当前协议筛选条件。 */
  it('查找、翻页和周期刷新都保留协议条件', async () => {
    vi.mocked(collect.listSources).mockResolvedValue(
      page([source('http')], 101),
    )
    const { wrapper } = await render('/collect/http')
    await click(wrapper, '下一页')
    expect(collect.listSources).toHaveBeenLastCalledWith(
      expect.objectContaining({ protocol: 'http', page: 2 }),
    )
    await wrapper
      .get('input[placeholder="搜索数据源名称或编码"]')
      .setValue('  能源  ')
    await click(wrapper, '查找')
    expect(collect.listSources).toHaveBeenLastCalledWith(
      expect.objectContaining({ protocol: 'http', page: 1, q: '能源' }),
    )
    await vi.advanceTimersByTimeAsync(10_000)
    expect(collect.listSources).toHaveBeenLastCalledWith(
      expect.objectContaining({ protocol: 'http', page: 1, q: '能源' }),
    )
  })

  /** 验证切换协议页时重置筛选、关闭弹窗并退订旧订阅。 */
  it('切换协议页清空筛选、关闭原表单并退订原数据源', async () => {
    const { wrapper, router } = await render('/collect/opcua')
    const unsubscribe = subscribe.mock.results[0]?.value
    await wrapper
      .get('input[placeholder="搜索数据源名称或编码"]')
      .setValue('PLC')
    await click(wrapper, '新增数据源')
    await router.push('/collect/http')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(
      wrapper.get('input[placeholder="搜索数据源名称或编码"]').element,
    ).toHaveProperty('value', '')
    expect(router.currentRoute.value.query.source).toBe('http')
    expect(unsubscribe).toHaveBeenCalledOnce()
    vi.mocked(collect.listSources).mockClear()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(collect.listSources).toHaveBeenCalledTimes(1)
    expect(collect.listSources).toHaveBeenLastCalledWith(
      expect.objectContaining({ protocol: 'http', page: 1 }),
    )
  })
})

/** 数据源链接定位、旧路径重定向、竞态防护与轮询稳定性。 */
describe('选中源与链接', () => {
  /** 验证旧地址中的非 OPC UA 数据源自动跳转至对应协议页面。 */
  it.each([
    ['http', '/collect/http'],
    ['modbus_tcp', '/collect/modbus-tcp'],
    ['s7', '/collect/s7'],
  ] satisfies [CollectProtocol, string][])(
    '旧 OPC UA 地址里的 %s 源跳到对应页面',
    async (protocol, path) => {
      vi.mocked(collect.getSource).mockResolvedValue(source(protocol))
      const { router, wrapper } = await render(
        `/collect/opcua?source=${protocol}&theme=light&embed=1#points`,
      )
      await flushPromises()
      expect(router.currentRoute.value.path).toBe(path)
      expect(router.currentRoute.value.query).toEqual({
        source: protocol,
        theme: 'light',
        embed: '1',
      })
      expect(router.currentRoute.value.hash).toBe('#points')
      expect(wrapper.get('[data-test="active-source-name"]').text()).toBe(
        `${protocol} 数据源`,
      )
    },
  )

  /** 验证链接指向其他分页的同协议数据源时保留选中状态。 */
  it('链接指向本协议的其他分页数据源时保留选择', async () => {
    vi.mocked(collect.getSource).mockResolvedValue(source('http', 'offpage'))
    const { wrapper, router } = await render('/collect/http?source=offpage')
    expect(wrapper.get('[data-test="active-source-name"]').text()).toBe(
      'offpage 数据源',
    )
    expect(router.currentRoute.value.query.source).toBe('offpage')
  })

  /** 验证指向已删除数据源的链接回落至首个可用源。 */
  it('已删除的链接回落到当前协议第一个数据源', async () => {
    const { router } = await render('/collect/http?source=gone')
    expect(router.currentRoute.value.query.source).toBe('http')
  })

  /** 验证数据源详情失败时保留链接并支持重试。 */
  it('源详情读取失败保留链接并显示重试入口', async () => {
    vi.mocked(collect.getSource).mockRejectedValue(new Error('暂时不可用'))
    const { wrapper, router } = await render('/collect/http?source=offpage')
    expect(wrapper.text()).toContain('加载数据源失败')
    expect(router.currentRoute.value.query.source).toBe('offpage')
    vi.mocked(collect.getSource).mockResolvedValue(source('http', 'offpage'))
    await click(wrapper, '重试')
    expect(wrapper.get('[data-test="active-source-name"]').text()).toBe(
      'offpage 数据源',
    )
  })

  /** 验证切页前发起的慢响应不会覆盖新页面状态。 */
  it('切页前发出的慢请求返回后不能污染新页面或改写地址', async () => {
    const slow = deferred<Page<CollectSource>>()
    vi.mocked(collect.listSources).mockImplementationOnce(() => slow.promise)
    const { wrapper, router } = await render('/collect/opcua')
    await router.push('/collect/http')
    await flushPromises()
    slow.resolve(page([source('opcua')]))
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/collect/http')
    expect(router.currentRoute.value.query.source).toBe('http')
    expect(wrapper.get('[data-test="active-source-name"]').text()).toBe(
      'http 数据源',
    )
  })

  /** 验证同页并发查询仅采用最后一次请求结果。 */
  it('同页快速查询只应用最后一次结果', async () => {
    const { wrapper } = await render('/collect/http')
    const slow = deferred<Page<CollectSource>>()
    vi.mocked(collect.listSources).mockImplementationOnce(() => slow.promise)
    await click(wrapper, '查找')
    vi.mocked(collect.listSources).mockResolvedValue(
      page([source('http', 'new')]),
    )
    vi.mocked(collect.getSource).mockResolvedValue(source('http'))
    await wrapper
      .get('input[placeholder="搜索数据源名称或编码"]')
      .setValue('new')
    await click(wrapper, '查找')
    slow.resolve(page([source('http', 'old')]))
    await flushPromises()
    expect(wrapper.find('main aside').text()).toContain('new 数据源')
    expect(wrapper.find('main aside').text()).not.toContain('old 数据源')
  })

  /** 验证轮询刷新不会关闭批量导入弹窗或清空已选文件。 */
  it('批量导入弹窗已选 CSV 后，数据源周期轮询不关闭窗口也不清空已选文件', async () => {
    const { wrapper } = await render('/collect/opcua')
    await click(wrapper, '批量导入')
    const listPointsCalls = vi.mocked(collect.listPoints).mock.calls.length

    const dialog = wrapper.getComponent(ImportPointsDialog)
    const file = {
      name: 'points.csv',
      text: () => Promise.resolve('点位编码,名称,寻址串\nt1,温度,ns=2;s=T1'),
    } as File
    dialog.getComponent(DtFilePicker).vm.$emit('select', [file])
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('points.csv')
    expect(wrapper.text()).toContain('1 行通过字段校验')

    await vi.advanceTimersByTimeAsync(10_000)
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('points.csv')
    expect(wrapper.text()).toContain('1 行通过字段校验')
    expect(collect.listPoints).toHaveBeenCalledTimes(listPointsCalls)
  })
})
