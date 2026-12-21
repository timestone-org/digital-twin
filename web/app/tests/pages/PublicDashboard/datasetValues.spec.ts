/** @fileoverview 2D 孪生台账标量在编辑预览与公开页面中的真实渲染对照。 */
import type {
  DashboardNodePayload,
  DashboardNodeView,
  DashboardPayload,
  PublicDashboardPayload,
} from '@dt/contracts'
import { __resetProviders } from '@dt/datasources'
import { __resetConfigControls, __resetModules, getModule } from '@dt/modules'
import { TWIN_2D_CONFIG_KEY } from '@dt/twin2d'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest'

import { configureApiClient } from '@/api/client'
import { toPublicBinding } from '@/api/dashboardShareWire'
import {
  __resetDashboardBootstrap,
  installDashboardModules,
} from '@/bootstrap/dashboard'
import EditorPreview from '@/pages/DashboardEditor/components/EditorPreview.vue'
import { useEditorDataSources } from '@/pages/DashboardEditor/scripts/useEditorDataSources'
import PublicDashboard from '@/pages/PublicDashboard/index.vue'

import type { TopicHandler } from '@/runtime/topicRegistry'

const routeToken = ref('test-ticket')
const publicHandlers = new Map<string, Set<TopicHandler>>()
vi.mock('vue-router', () => ({
  useRoute: () => ({
    /** 返回当前路由对应的公开票据参数。 */
    get params() {
      return { publicToken: routeToken.value }
    },
  }),
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@/composables/useRealtimeChannel', () => ({
  usePublicRealtimeChannel: () => channel(),
  useRealtimeChannel: () => channel(),
  closeRealtimeChannel: vi.fn(),
}))

/** 创建测试用实时通道对象。 */
function channel() {
  return {
    isConnected: ref(true),
    connectionState: ref('open'),
    isRejected: ref(false),
    publicAbnormalCloses: ref(0),
    subscribe: vi.fn((topic: string, handler: TopicHandler) => {
      const set = publicHandlers.get(topic) ?? new Set<TopicHandler>()
      set.add(handler)
      publicHandlers.set(topic, set)
      return () => {
        set.delete(handler)
      }
    }),
  }
}

const getPublicDashboard =
  vi.fn<
    (token: string, signal?: AbortSignal) => Promise<PublicDashboardPayload>
  >()
vi.mock('@/api/dashboardShare', () => ({
  getPublicDashboard: (token: string, signal?: AbortSignal) =>
    getPublicDashboard(token, signal),
}))

const TS = '2026-11-03T01:00:00Z' // 测试固定时间戳
const VALUE = 36.5 // 默认台账标量读数
let fetchMock: MockInstance<typeof globalThis.fetch>

/**
 * 构造统一信封格式的 HTTP 响应。
 * @param data 响应数据载荷。
 * @param status HTTP 状态码。
 */
function response(data: unknown, status = 200): Response {
  return new Response(
    JSON.stringify({
      code: status === 200 ? 0 : 41016,
      message: '读数不可用',
      data,
      trace_id: 'trace',
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  )
}

/**
 * 构造公开台账最新值列表载荷。
 * @param value 标量读数。
 */
function publicLatest(value = VALUE) {
  return {
    items: [
      {
        dataset_key: 'ds:demo_heat_recovery:排风设备运行状态',
        status: 'ok',
        value,
        ts: TS,
        stale_at: null,
        message: null,
      },
    ],
  }
}

/**
 * 模拟台账与公开读数接口请求响应。
 * @param input 请求地址或请求对象。
 */
function fetchDataset(input: string | URL | Request): Promise<Response> {
  const path =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url
  if (path.includes('/public-dashboards/'))
    return Promise.resolve(
      response(publicLatest(routeToken.value === 'other-ticket' ? 42 : VALUE)),
    )
  if (path === '/api/v1/platform/dataset-tables:batch-latest')
    return Promise.resolve(
      response({
        items: [
          {
            code: 'demo_heat_recovery',
            is_missing: false,
            ts: TS,
            values: { 排风设备运行状态: VALUE },
            computed: {},
            column_keys: ['排风设备运行状态'],
            collect_mode: 'aggregate',
            collect_interval_ms: 300000,
            is_enabled: true,
          },
        ],
      }),
    )
  return Promise.reject(new Error(`未预期的请求：${path}`))
}
// 包含台账绑定的测试 2D 节点视图
const NODE: DashboardNodeView = {
  id: 'twin-module',
  parentId: null,
  clientKey: null,
  moduleType: 'twin-2d-view',
  x: 0,
  y: 0,
  w: 400,
  h: 300,
  zIndex: 0,
  isVisible: true,
  configJson: {
    [TWIN_2D_CONFIG_KEY]: {
      version: 1,
      canvas: { width: 400, height: 300 },
      styles: [
        {
          id: 'reading-probe',
          name: '读数',
          size: { w: 120, h: 60 },
          prims: [
            {
              id: 'reading',
              kind: 'txt',
              src: { kind: 'slot', slot: 'value' },
            },
          ],
          slots: [{ key: 'value', label: '运行状态', placeholder: '--' }],
        },
      ],
      nodes: [{ id: 'device', styleId: 'reading-probe', x: 20, y: 20 }],
    },
  },
  bindings: [
    toPublicBinding({
      id: 'dataset-binding',
      field_key: 'nodeValues[0].value',
      source_kind: 'dataset',
      node_key: null,
      static_value_json: null,
      compute_json: null,
      detail_json: {
        dataset_key: 'ds:demo_heat_recovery:排风设备运行状态',
        range: {},
      },
      transform_json: null,
    }),
  ],
}

// 公开大屏测试文档载荷
const PUBLIC_PAYLOAD: PublicDashboardPayload = {
  name: '能源系统 2D',
  description: null,
  designWidth: 400,
  designHeight: 300,
  schemaVersion: 1,
  themeJson: {},
  chromeJson: {},
  updatedAt: TS,
  nodes: [NODE],
}

// 编辑器测试节点载荷
const EDITOR_NODE: DashboardNodePayload = {
  ...NODE,
  dashboardId: 'dashboard',
  createdAt: TS,
  updatedAt: TS,
  bindings: NODE.bindings.map((binding) => ({
    ...binding,
    nodeId: NODE.id,
    createdAt: TS,
    updatedAt: TS,
  })),
}

/** 创建用于挂载编辑器预览的宿主组件。 */
function editorHost() {
  return defineComponent({
    /** 初始化编辑器数据源并返回预览渲染函数。 */
    setup() {
      installDashboardModules()
      const dashboard = ref<DashboardPayload | null>({
        ...PUBLIC_PAYLOAD,
        id: 'dashboard',
        projectId: 'project',
        rowVersion: 1,
        isPublic: true,
        createdAt: TS,
        nodes: [EDITOR_NODE],
      })
      useEditorDataSources(dashboard, () => [EDITOR_NODE])
      return () =>
        h(EditorPreview, {
          nodes: [EDITOR_NODE],
          design: { width: 400, height: 300 },
          getManifest: getModule,
          chromeJson: {},
          dashboardId: 'dashboard',
        })
    },
  })
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  __resetModules()
  __resetConfigControls()
  __resetProviders()
  __resetDashboardBootstrap()
  publicHandlers.clear()
  routeToken.value = 'test-ticket'
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(TS))
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  getPublicDashboard.mockReset().mockResolvedValue(PUBLIC_PAYLOAD)
  configureApiClient({ getToken: () => 'ordinary-session' })
  fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(fetchDataset)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  configureApiClient({ getToken: () => null })
})

/** 挂载公开大屏页面并等待节点渲染完成。 */
async function openPublic() {
  const wrapper = mount(PublicDashboard)
  await flushPromises()
  await vi.waitFor(() => expect(wrapper.find('.t2-node').exists()).toBe(true))
  return wrapper
}

/** 验证 2D 台账标量在编辑器预览与公开页的一致性。 */
describe('2D 台账标量的页面一致性', () => {
  /** 验证编辑器预览展示台账列最新值。 */
  it('编辑器预览显示台账列已有的最新值', async () => {
    const wrapper = mount(editorHost())
    await flushPromises()
    await vi.waitFor(() => expect(wrapper.find('.t2-node').exists()).toBe(true))

    expect(wrapper.get('.t2-node').text()).toBe('36.5')
  })

  /** 验证公开页展示同一已发布绑定的台账最新值。 */
  it('公开页显示同一已发布绑定的台账最新值', async () => {
    const wrapper = await openPublic()

    expect(wrapper.get('.t2-node').text()).toBe('36.5')
    expect(wrapper.get('[data-test="public-status"]').text()).toBe(
      '台账数据 · 每分钟更新',
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [path, options] = fetchMock.mock.calls[0] ?? []
    expect(path).toBe(
      '/api/v1/platform/public-dashboards/test-ticket/dataset-latest',
    )
    expect(options?.headers).not.toHaveProperty('Authorization')
    expect(options?.signal).toBeInstanceOf(AbortSignal)
  })

  /** 验证授权失效后清除既有读数并提示失败。 */
  it.each([401, 403, 404])('授权失效%s后清掉既有读数', async (status) => {
    const wrapper = await openPublic()
    expect(wrapper.get('.t2-node').text()).toBe('36.5')
    fetchMock.mockResolvedValueOnce(response(null, status))

    await vi.advanceTimersByTimeAsync(60000)

    expect(wrapper.get('.t2-node').text()).toBe('--')
    expect(wrapper.text()).toContain('1 个读数获取失败')
    expect(wrapper.text()).not.toContain('数据可能过期')
  })

  /** 验证切屏等待新文档期间清空旧值且不发起无效查询。 */
  it('切屏等待新文档时清掉旧值且不以旧绑定查询新票据', async () => {
    const wrapper = await openPublic()
    expect(wrapper.get('.t2-node').text()).toBe('36.5')
    let resolveNew: ((value: PublicDashboardPayload) => void) | undefined
    getPublicDashboard.mockImplementationOnce(
      () =>
        new Promise<PublicDashboardPayload>((resolve) => {
          resolveNew = resolve
        }),
    )

    routeToken.value = 'other-ticket'
    await flushPromises()

    expect(wrapper.get('.t2-node').text()).toBe('--')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    resolveNew?.(PUBLIC_PAYLOAD)
    await flushPromises()
    expect(wrapper.get('.t2-node').text()).toBe('42')
  })

  /** 验证暂态故障时保留最后值并展示陈旧标记。 */
  it.each([503, 0])('暂态故障%s保留最后值并显示陈旧标记', async (status) => {
    const wrapper = await openPublic()
    if (status === 0) fetchMock.mockRejectedValueOnce(new Error('断网'))
    else fetchMock.mockResolvedValueOnce(response(null, status))

    await vi.advanceTimersByTimeAsync(60000)

    expect(wrapper.get('.t2-node').text()).toBe('36.5')
    expect(wrapper.text()).toContain('数据可能过期')
  })

  /** 验证切换票据时取消旧读取并忽略迟到结果。 */
  it('切换票据立即取消旧读取，迟到结果不能写入新屏', async () => {
    let resolveOld: ((value: Response) => void) | undefined
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveOld = resolve
        }),
    )
    const wrapper = await openPublic()
    const oldSignal = fetchMock.mock.calls[0]?.[1]?.signal

    routeToken.value = 'other-ticket'
    await flushPromises()

    expect(oldSignal?.aborted).toBe(true)
    expect(wrapper.get('.t2-node').text()).toBe('42')
    resolveOld?.(response(publicLatest(36.5)))
    await flushPromises()
    expect(wrapper.get('.t2-node').text()).toBe('42')
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      '/api/v1/platform/public-dashboards/test-ticket/dataset-latest',
      '/api/v1/platform/public-dashboards/other-ticket/dataset-latest',
    ])
  })

  /** 验证公开大屏收到 WS 台账标量推送后即时更新界面并退避分钟轮询。 */
  it('公开大屏收到 WS 台账推送后即时更新读数与状态文案，且退避分钟轮询', async () => {
    const wrapper = await openPublic()
    expect(wrapper.get('.t2-node').text()).toBe('36.5')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    for (const handler of publicHandlers.get('public:test-ticket') ?? []) {
      handler({
        items: [
          {
            kind: 'dataset',
            datasetKey: 'ds:demo_heat_recovery:排风设备运行状态',
            tableCode: 'demo_heat_recovery',
            state: 'ok',
            value: 88.8,
            timestampMs: Date.parse(TS),
            staleAtMs: null,
          },
        ],
      })
    }
    await flushPromises()

    expect(wrapper.get('.t2-node').text()).toBe('88.8')
    expect(wrapper.get('[data-test="public-status"]').text()).toBe(
      '台账数据 · 实时推送',
    )
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
