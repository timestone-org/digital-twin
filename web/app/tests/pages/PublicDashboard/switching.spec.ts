/** @fileoverview 公开大屏的画布、页签和读数随成功加载的文档一起切换。 */
import type { DashboardNodeView, PublicDashboardPayload } from '@dt/contracts'
import { __resetConfigControls, __resetModules } from '@dt/modules'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __resetDashboardBootstrap } from '@/bootstrap/dashboard'
import PublicDashboard from '@/pages/PublicDashboard/index.vue'
import type { TopicHandler } from '@/runtime/topicRegistry'

const ticket = ref('site-a')
const push = vi.fn((to: { params: { publicToken: string } }) => {
  ticket.value = to.params.publicToken
  return Promise.resolve()
})
vi.mock('vue-router', () => ({
  useRoute: () => ({
    /** 返回当前路由对应的公开票据参数。 */
    get params() {
      return { publicToken: ticket.value }
    },
  }),
  useRouter: () => ({ push }),
}))

const streams = new Map<string, Set<TopicHandler>>()
const subscribe = vi.fn((topic: string, handler: TopicHandler) => {
  const listeners = streams.get(topic) ?? new Set<TopicHandler>()
  streams.set(topic, listeners)
  listeners.add(handler)
  return () => listeners.delete(handler)
})
const channel = {
  subscribe,
  connectionState: ref('open'),
  isConnected: ref(true),
  isRejected: ref(false),
  publicAbnormalCloses: ref(0),
}
const connect = vi.fn<(token: string) => typeof channel>(() => channel)
vi.mock('@/composables/useRealtimeChannel', () => ({
  usePublicRealtimeChannel: (token: string) => connect(token),
  useRealtimeChannel: () => channel,
  closeRealtimeChannel: vi.fn(),
}))

const getPublicDashboard =
  vi.fn<
    (token: string, signal?: AbortSignal) => Promise<PublicDashboardPayload>
  >()
vi.mock(import('@/api/dashboardShare'), async (importOriginal) => ({
  ...(await importOriginal()),
  getPublicDashboard: (token: string, signal?: AbortSignal) =>
    getPublicDashboard(token, signal),
}))

// 测试用导航页签节点
const TABS: DashboardNodeView = {
  id: 'tabs',
  parentId: null,
  clientKey: null,
  moduleType: 'nav-tabs',
  x: 0,
  y: 0,
  w: 600,
  h: 60,
  zIndex: 0,
  isVisible: true,
  configJson: {
    items: [
      { label: '总览', emitValue: 'a' },
      { label: '明细', emitValue: 'b' },
    ],
  },
  bindings: [],
}

/**
 * 构造指定标题的公开大屏测试文档。
 * @param title 大屏标题。
 */
function documentFor(title: string): PublicDashboardPayload {
  return {
    name: title,
    description: null,
    designWidth: 800,
    designHeight: 500,
    schemaVersion: 1,
    updatedAt: '2026-12-04T10:00:00Z',
    themeJson: {},
    chromeJson: {
      interactions: [
        {
          id: 'switch',
          source: { nodeId: TABS.id, event: 'select' },
          action: {
            type: 'navigateByValue',
            routes: [
              { value: 'a', target: 'site-a' },
              { value: 'b', target: 'site-b' },
            ],
          },
        },
      ],
    },
    nodes: [
      TABS,
      {
        ...TABS,
        id: 'reading',
        moduleType: 'info-card',
        y: 80,
        configJson: { items: [{ label: title, precision: 0 }] },
        bindings: [
          {
            id: 'binding',
            fieldKey: 'cardValues[0].value',
            sourceKind: 'opcua',
            nodeKey: 'p:temp',
            staticValueJson: null,
            computeJson: null,
            detailJson: null,
            transformJson: null,
          },
        ],
      },
    ],
  }
}

/**
 * 向指定主题的监听器推送一条温度读数。
 * @param topic 订阅主题名称。
 * @param value 推送的数值。
 */
function frame(topic: string, value: number): void {
  for (const handler of streams.get(topic) ?? [])
    handler({
      items: [
        {
          nodeKey: 'p:temp',
          state: 'ok',
          value,
          timestampMs: 1_800_000_000_000,
          quality: 'good',
        },
      ],
    })
}

/** 挂起一次公开大屏文档请求并返回控制句柄。 */
function deferDocument() {
  /**
   * 结束待决文档请求并返回载荷。
   * @param doc 公开大屏文档载荷。
   */
  let resolve: (doc: PublicDashboardPayload) => void = () => undefined
  /**
   * 以错误结束待决文档请求。
   * @param error 失败原因。
   */
  let reject: (error: Error) => void = () => undefined
  const promise = new Promise<PublicDashboardPayload>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  getPublicDashboard.mockReturnValueOnce(promise)
  return { resolve, reject }
}

/** 挂载公开大屏并完成初始数据推送校验。 */
async function openDashboard() {
  const page = mount(PublicDashboard)
  await flushPromises()
  await vi.waitFor(() => expect(page.find('.ic-value').exists()).toBe(true))
  await vi.waitFor(() =>
    expect(page.get('[aria-pressed="true"]').text()).toBe('总览'),
  )
  frame('public:site-a', 17)
  await flushPromises()
  expect(page.get('.ic-value').text()).toBe('17')
  return page
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  ticket.value = 'site-a'
  streams.clear()
  subscribe.mockClear()
  connect.mockClear()
  push.mockClear()
  __resetModules()
  __resetConfigControls()
  __resetDashboardBootstrap()
  getPublicDashboard.mockReset().mockResolvedValue(documentFor('A 画面'))
})

/** 验证公开大屏切换过程中的画面、页签与订阅行为。 */
describe('公开大屏切换', () => {
  /** 验证切换页签期间保留原画面并在新文档就绪后恢复订阅。 */
  it('点击明细页签后保留总览画面及其选中态，按新文档恢复同点位订阅', async () => {
    const page = await openDashboard()
    const next = deferDocument()
    await page.get('[aria-pressed="false"]').trigger('click')
    await flushPromises()

    expect(connect).toHaveBeenLastCalledWith('site-b')
    expect(page.find('[data-test="public-switching"]').exists()).toBe(true)
    expect(page.text()).toContain('A 画面')
    expect(page.get('[aria-pressed="true"]').text()).toBe('总览')
    expect(page.get('.ic-value').text()).not.toBe('17')
    expect(page.get('[data-test="public-status"]').text()).not.toContain(
      '实时数据',
    )
    expect(subscribe.mock.calls.map(([topic]) => topic)).toEqual([
      'public:site-a',
    ])
    expect(streams.get('public:site-a')?.size).toBe(0)
    expect(streams.has('public:site-b')).toBe(false)
    await page.get('[aria-pressed="false"]').trigger('click')
    expect(page.get('[aria-pressed="true"]').text()).toBe('总览')
    expect(push).toHaveBeenCalledTimes(1)
    frame('public:site-a', 25)
    frame('public:site-b', 28)
    await flushPromises()
    expect(page.text()).not.toContain('25')
    expect(page.text()).not.toContain('28')

    next.resolve(documentFor('B 画面'))
    await flushPromises()
    expect(page.get('[aria-pressed="true"]').text()).toBe('明细')
    expect(page.text()).toContain('B 画面')
    expect(page.find('[data-test="public-switching"]').exists()).toBe(false)
    expect(subscribe.mock.calls.map(([topic]) => topic)).toEqual([
      'public:site-a',
      'public:site-b',
    ])
    expect(streams.get('public:site-a')?.size).toBe(0)
    expect(streams.get('public:site-b')?.size).toBe(1)
    frame('public:site-a', 99)
    await flushPromises()
    expect(page.text()).not.toContain('99')
    frame('public:site-b', 36)
    await flushPromises()
    expect(page.get('.ic-value').text()).toBe('36')
    expect(page.get('[data-test="public-status"]').text()).toBe('实时数据')
  })

  /** 验证切屏未就绪时返回原票据可恢复原主题订阅且卸载后释放订阅。 */
  it('切走未就绪又回到仍展示的文档时恢复原票据订阅，离开后释放订阅', async () => {
    const page = await openDashboard()
    expect(streams.get('public:site-a')?.size).toBe(1)
    frame('public:site-a', 18)
    await flushPromises()
    expect(page.get('.ic-value').text()).toBe('18')

    const slow = deferDocument()
    ticket.value = 'site-b'
    await flushPromises()
    expect(streams.get('public:site-a')?.size).toBe(0)
    expect(streams.has('public:site-b')).toBe(false)
    expect(page.get('.ic-value').text()).not.toBe('18')
    expect(page.get('[data-test="public-status"]').text()).not.toContain(
      '实时数据',
    )
    frame('public:site-a', 19)
    await flushPromises()
    expect(page.text()).not.toContain('19')

    ticket.value = 'site-a'
    await flushPromises()
    slow.resolve(documentFor('B 画面'))
    await flushPromises()
    expect(connect).toHaveBeenLastCalledWith('site-a')
    expect(page.get('[aria-pressed="true"]').text()).toBe('总览')
    expect(page.text()).toContain('A 画面')
    expect(page.text()).not.toContain('B 画面')
    expect(subscribe.mock.calls.map(([topic]) => topic)).toEqual([
      'public:site-a',
      'public:site-a',
    ])
    expect(streams.get('public:site-a')?.size).toBe(1)
    expect(streams.has('public:site-b')).toBe(false)
    expect(page.get('[data-test="public-status"]').text()).toBe('实时数据')

    frame('public:site-a', 27)
    await flushPromises()
    expect(page.get('.ic-value').text()).toBe('27')
    frame('public:site-a', 28)
    await flushPromises()
    expect(page.get('.ic-value').text()).toBe('28')

    page.unmount()
    expect(streams.get('public:site-a')?.size).toBe(0)
  })

  /** 验证快速切换时忽略迟到文档并在目标失败时清理旧画面。 */
  it('快速改跳后忽略迟到文档；目标失败时撤掉旧画面与订阅', async () => {
    const page = await openDashboard()
    const slow = deferDocument()
    ticket.value = 'site-b'
    await flushPromises()
    const latest = deferDocument()
    ticket.value = 'site-c'
    await flushPromises()
    slow.resolve(documentFor('B 画面'))
    await flushPromises()
    expect(page.text()).toContain('A 画面')
    expect(page.text()).not.toContain('B 画面')
    latest.reject(new Error('目标无法读取'))
    await flushPromises()
    expect(page.find('[data-test="public-stage"]').exists()).toBe(false)
    expect(page.text()).toContain('加载失败')
    expect(subscribe.mock.calls.map(([topic]) => topic)).toEqual([
      'public:site-a',
    ])
  })
})
