/**
 * @fileoverview 知识库对话实时点位卡片的渲染、订阅生命周期与竞态处理测试。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { computed, ref } from 'vue'
import type { CollectSource } from '@dt/contracts'
import type { LivePoint } from '@/features/knowledgeChat/liveTools'
import * as collect from '@/api/collect'
import { MAX_ACTIVE_LIVE_CARDS } from '@/config/app'
import ChatLivePoint from '@/pages/KnowledgeChat/components/ChatLivePoint.vue'
import {
  createLiveSources,
  LIVE_SOURCES,
} from '@/pages/KnowledgeChat/scripts/liveSources'
import {
  FIRST_FRAME_TIMEOUT_MS,
  STREAM_TIMEOUT_MS,
} from '@/pages/KnowledgeChat/scripts/useLivePoint'
import type { TopicHandler } from '@/runtime/topicRegistry'
import { LIVE_POINT, POINT, POINT_PAGE, SOURCE } from '@/testing/knowledgeLive'

vi.mock('@/api/collect', () => ({ getSource: vi.fn(), listPoints: vi.fn() }))
const transport = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: transport.get,
}))
const connected = ref(true)
let handlers = new Map<string, TopicHandler>()
let unsubscribed: string[] = []
let subscriptions: string[] = []
const wrappers: ReturnType<typeof mount>[] = []
/**
 * 向测试点位主题推送一条模拟采样数据。
 * @param value 点位读数
 * @param quality 数据质量标识
 */
function push(value: unknown, quality = 'good') {
  handlers.get(`collect:${SOURCE.id}`)?.({
    items: [
      {
        nodeKey: POINT.node_key,
        state: 'ok',
        value,
        timestampMs: Date.UTC(2026, 8, 10),
        quality,
      },
    ],
  })
}
/**
 * 挂载实时点位卡片组件并纳入统一清理列表。
 * @param sources 共享实时数据源管理器
 * @param point 待展示的实时点位配置
 */
function open(sources = createLiveSources(), point: LivePoint = LIVE_POINT) {
  const wrapper = mount(ChatLivePoint, {
    props: { point, enabled: true },
    global: { provide: { [LIVE_SOURCES]: sources }, stubs: { teleport: true } },
  })
  wrappers.push(wrapper)
  return wrapper
}
beforeEach(() => {
  vi.useFakeTimers()
  connected.value = true
  handlers = new Map()
  subscriptions = []
  unsubscribed = []
  vi.mocked(collect.getSource).mockResolvedValue(SOURCE)
  vi.mocked(collect.listPoints).mockResolvedValue(POINT_PAGE)
  transport.get.mockReturnValue({
    isConnected: connected,
    connectionState: computed(() => (connected.value ? 'open' : 'closed')),
    isRejected: ref(false),
    subscribe: (topic: string, handler: TopicHandler) => {
      subscriptions.push(topic)
      handlers.set(topic, handler)
      return () => {
        unsubscribed.push(topic)
        handlers.delete(topic)
      }
    },
  })
})
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  vi.useRealTimers()
  vi.resetAllMocks()
})
/** 验证数值零与布尔假值、质量状态及采样时间均正常展示。 */
it('renders streamed zero and false values, quality and sampling time', async () => {
  const wrapper = open()
  await flushPromises()
  expect(wrapper.text()).toContain('等待最新读数')
  push(0)
  await flushPromises()
  expect(wrapper.find('.chat-live-point__value').text()).toContain('0')
  expect(wrapper.text()).toContain('持续接收')
  expect(wrapper.get('.chat-live-point__status').attributes('title')).toContain(
    '2026',
  )
  push(false, 'bad')
  await flushPromises()
  expect(wrapper.find('.chat-live-point__value').text()).toContain('false')
  expect(wrapper.text()).toContain('质量不可用')
})
/** 验证 PLC 数据源订阅对应主题并展示协议与来源名称。 */
it('uses the PLC source topic and shows its protocol with the source name', async () => {
  vi.mocked(collect.getSource).mockResolvedValue({
    ...SOURCE,
    protocol: 'modbus_tcp',
  })
  const wrapper = open()
  await flushPromises()
  expect(subscriptions).toEqual([`collect:${SOURCE.id}`])
  await wrapper.get('button[aria-label="数值卡片设置"]').trigger('click')
  expect(wrapper.text()).toContain('数据源：一号机 · Modbus TCP')
  push(12.5)
  await flushPromises()
  expect(wrapper.get('.chat-live-point__value').text()).toBe('12.50 ℃')
})
/** 验证同名编码点位在不同数据源下按独立主题隔离更新。 */
it('keeps OPC UA and PLC points with the same code on separate source topics', async () => {
  const secondId = '00000000-0000-4000-8000-000000000003'
  const secondSource: CollectSource = {
    ...SOURCE,
    id: secondId,
    name: '二号线 PLC',
    protocol: 'modbus_tcp',
  }
  const secondPoint = {
    ...POINT,
    source_id: secondId,
    node_key: `${secondId}:temp`,
  }
  vi.mocked(collect.getSource).mockImplementation((sourceId) =>
    Promise.resolve(sourceId === secondId ? secondSource : SOURCE),
  )
  vi.mocked(collect.listPoints).mockImplementation((query) =>
    Promise.resolve({
      ...POINT_PAGE,
      items: query?.sourceId === secondId ? [secondPoint] : [POINT],
    }),
  )
  const shared = createLiveSources()
  const first = open(shared)
  const second = open(shared, {
    ...LIVE_POINT,
    source_id: secondId,
    node_key: secondPoint.node_key,
  })
  await flushPromises()
  expect(subscriptions).toEqual([`collect:${SOURCE.id}`, `collect:${secondId}`])
  push(21)
  handlers.get(`collect:${secondId}`)?.({
    items: [
      {
        nodeKey: secondPoint.node_key,
        state: 'ok',
        value: 32,
        timestampMs: Date.UTC(2026, 8, 10),
        quality: 'good',
      },
    ],
  })
  await flushPromises()
  expect(first.get('.chat-live-point__value').text()).toBe('21.00 ℃')
  expect(second.get('.chat-live-point__value').text()).toBe('32.00 ℃')
})
/** 验证断连期间将旧读数标记为过期并在收到新数据后恢复。 */
it('marks old values stale through disconnect and until a new frame arrives', async () => {
  const wrapper = open()
  await flushPromises()
  push(23)
  await flushPromises()
  connected.value = false
  await flushPromises()
  expect(wrapper.text()).toContain('数据可能过期')
  expect(wrapper.find('.chat-live-point__value--stale').text()).toContain('23')
  connected.value = true
  await flushPromises()
  expect(wrapper.text()).toContain('等待最新读数')
  push(24)
  await flushPromises()
  expect(wrapper.text()).toContain('持续接收')
})
/** 验证支持暂停、恢复及卸载时释放订阅与定时器。 */
it('pauses, restores and unsubscribes on unmount', async () => {
  const wrapper = open()
  await flushPromises()
  push(22)
  await flushPromises()
  await wrapper.find('button').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('已暂停')
  expect(unsubscribed).toHaveLength(1)
  await wrapper.find('button').trigger('click')
  await flushPromises()
  expect(subscriptions).toHaveLength(2)
  wrapper.unmount()
  expect(unsubscribed).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(0)
})
/** 验证同源第二张卡片复用缓存初始值且卸载不影响首张卡片订阅。 */
it('second same-source card receives cached initial values and does not unsubscribe the first', async () => {
  const sources = createLiveSources()
  const first = open(sources)
  await flushPromises()
  push(26)
  await flushPromises()
  const second = open(sources)
  await flushPromises()
  expect(second.find('.chat-live-point__value').text()).toContain('26')
  expect(subscriptions).toHaveLength(1)
  second.unmount()
  expect(unsubscribed).toHaveLength(0)
  push(27)
  await flushPromises()
  expect(first.find('.chat-live-point__value').text()).toContain('27')
})
/** 验证首帧超时后展示无数据提示与重连入口。 */
it('does not spin forever when the first frame is missing', async () => {
  const wrapper = open()
  await flushPromises()
  await vi.advanceTimersByTimeAsync(FIRST_FRAME_TIMEOUT_MS)
  expect(wrapper.text()).toContain('尚未收到点位数据')
  expect(wrapper.text()).toContain('重新连接')
})
/** 验证卡片卸载后迟到的元数据响应不会发起订阅。 */
it('late metadata cannot subscribe after the card is removed', async () => {
  let release: ((value: typeof SOURCE) => void) | undefined
  vi.mocked(collect.getSource).mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  const wrapper = open()
  wrapper.unmount()
  release?.(SOURCE)
  await flushPromises()
  expect(subscriptions).toHaveLength(0)
})
/** 验证连接保持期间收到权限撤回通知时展示提示并标记过期。 */
it('reports permission revocation while the socket remains connected', async () => {
  const wrapper = open()
  await flushPromises()
  push(22)
  await flushPromises()
  handlers.get(`collect:${SOURCE.id}`)?.onUnavailable?.('实时订阅已被撤回')
  await flushPromises()
  expect(wrapper.text()).toContain('实时订阅已被撤回')
  expect(wrapper.find('.chat-live-point__value--stale').exists()).toBe(true)
})
/** 验证元数据缺失或无权限时展示错误且不发起订阅。 */
it('reports missing or denied metadata and never subscribes', async () => {
  vi.mocked(collect.getSource).mockRejectedValue(new Error('无采集权限'))
  const wrapper = open()
  await flushPromises()
  expect(wrapper.text()).toContain('无采集权限')
  expect(subscriptions).toHaveLength(0)
})
/** 验证历史非激活卡片自动释放订阅。 */
it('inactive historical cards release subscriptions', async () => {
  const wrapper = open()
  await flushPromises()
  await wrapper.setProps({ enabled: false })
  await flushPromises()
  expect(wrapper.text()).toContain('已停止')
  expect(unsubscribed).toHaveLength(1)
})

/** 验证 60 秒心跳周期内读数持续在线且长期静默后检测推送中断。 */
it('detects publisher silence even while the socket is open', async () => {
  const wrapper = open()
  await flushPromises()
  push(22)
  await flushPromises()
  await vi.advanceTimersByTimeAsync(62_000)
  expect(wrapper.text()).toContain('持续接收')
  expect(wrapper.text()).not.toContain('推送已中断')
  expect(wrapper.find('.chat-live-point__value--stale').exists()).toBe(false)
  push(22)
  await flushPromises()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wrapper.text()).toContain('持续接收')
  await vi.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS - 60_000)
  expect(wrapper.text()).toContain('推送已中断')
  expect(wrapper.find('.chat-live-point__value--stale').exists()).toBe(true)
  push(22)
  await flushPromises()
  expect(wrapper.text()).toContain('持续接收')
})
/** 验证无关点位的数据推送不会刷新当前点位的新鲜度。 */
it('unrelated points cannot keep an obsolete reading fresh', async () => {
  const wrapper = open()
  await flushPromises()
  push(22)
  await flushPromises()
  await vi.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS - 60_000)
  handlers.get(`collect:${SOURCE.id}`)?.({
    items: [
      {
        nodeKey: `${SOURCE.id}:another`,
        state: 'ok',
        value: 99,
        timestampMs: 0,
        quality: 'good',
      },
    ],
  })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wrapper.text()).toContain('推送已中断')
})
/** 验证同源后挂载的卡片在 60 秒心跳到达前不会复用缓存后立即过期。 */
it('second same-source card mounted at 50s stays live until the 60s heartbeat', async () => {
  const sources = createLiveSources()
  open(sources)
  await flushPromises()
  push(26)
  await flushPromises()
  await vi.advanceTimersByTimeAsync(50_000)
  const second = open(sources)
  await flushPromises()
  expect(second.find('.chat-live-point__value').text()).toContain('26')
  expect(second.text()).toContain('持续接收')
  expect(second.text()).not.toContain('推送已中断')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(second.text()).toContain('持续接收')
  push(26)
  await flushPromises()
  expect(second.text()).toContain('持续接收')
})

/** 验证切换点位标识时不会沿用旧点位的读数。 */
it('changing point identity never relabels the previous point value', async () => {
  const wrapper = open()
  await flushPromises()
  push(22)
  await flushPromises()
  await wrapper.setProps({
    point: {
      ...LIVE_POINT,
      node_key: `${SOURCE.id}:missing`,
      name: '另一个点位',
    },
  })
  await flushPromises()
  expect(wrapper.find('.chat-live-point__value').text()).not.toContain('22')
})

/** 验证数值读数默认保留两位小数并支持在设置中调整精度。 */
it('defaults numeric readings to two decimal places and allows adjustment', async () => {
  const wrapper = open()
  await flushPromises()
  push(39.78009033203125)
  await flushPromises()
  expect(wrapper.get('.chat-live-point__value').text()).toBe('39.78 ℃')
  await wrapper.get('button[aria-label="数值卡片设置"]').trigger('click')
  await flushPromises()
  await wrapper.get('input[aria-label="小数位"]').setValue('4')
  expect(wrapper.get('.chat-live-point__value').text()).toBe('39.7801 ℃')
  await wrapper.get('input[aria-label="小数位"]').setValue('0')
  expect(wrapper.get('.chat-live-point__value').text()).toBe('40 ℃')
  await wrapper.get('input[aria-label="小数位"]').setValue('')
  expect(wrapper.get('.chat-live-point__value').text()).toBe('39.78 ℃')
  push(0)
  await flushPromises()
  expect(wrapper.get('.chat-live-point__value').text()).toBe('0.00 ℃')
})

/** 验证小数位数受边界约束并在后续新读数中保持生效。 */
it('bounds decimal places and keeps the selection for new readings', async () => {
  const wrapper = open()
  await flushPromises()
  push(-1.23456789)
  await flushPromises()
  await wrapper.get('button[aria-label="数值卡片设置"]').trigger('click')
  await flushPromises()
  await wrapper.get('input[aria-label="小数位"]').setValue('12')
  expect(wrapper.get('.chat-live-point__value').text()).toBe('-1.2345678900 ℃')
  await wrapper.get('input[aria-label="小数位"]').setValue('-1')
  expect(wrapper.get('.chat-live-point__value').text()).toBe('-1 ℃')
  await wrapper.get('input[aria-label="小数位"]').setValue('3')
  push(2.5)
  await flushPromises()
  expect(wrapper.get('.chat-live-point__value').text()).toBe('2.500 ℃')
})

/** 验证非数值读数按原始文本展示而不做数值格式化。 */
it.each([
  ['running', 'running'],
  ['001.2300', '001.2300'],
  [null, 'null'],
  [true, 'true'],
  [{ value: 1 }, '{"value":1}'],
])('keeps non-numeric reading %j unchanged', async (reading, expected) => {
  const wrapper = open()
  await flushPromises()
  push(reading)
  await flushPromises()
  expect(wrapper.get('.chat-live-point__value').text()).toBe(`${expected} ℃`)
})

/** 验证未激活卡片展示配置的订阅上限并在传入零时回退默认值。 */
it('shows configured live card limit when disabled and falls back on zero', async () => {
  const custom = mount(ChatLivePoint, {
    props: { point: LIVE_POINT, enabled: false, limit: 5 },
    global: {
      provide: { [LIVE_SOURCES]: createLiveSources() },
      stubs: { teleport: true },
    },
  })
  wrappers.push(custom)
  await flushPromises()
  expect(custom.text()).toContain('已停止 · 仅最近5张卡片自动订阅')

  const fallback = mount(ChatLivePoint, {
    props: { point: LIVE_POINT, enabled: false, limit: 0 },
    global: {
      provide: { [LIVE_SOURCES]: createLiveSources() },
      stubs: { teleport: true },
    },
  })
  wrappers.push(fallback)
  await flushPromises()
  expect(fallback.text()).toContain(
    `已停止 · 仅最近${MAX_ACTIVE_LIVE_CARDS}张卡片自动订阅`,
  )
})
