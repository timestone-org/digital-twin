/** @fileoverview 验证实时通道握手协议、订阅分发、重连退避、会话绑定、公开票据、快照补偿、令牌续期与连接态行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'
import { effectScope, nextTick } from 'vue'

import {
  closeRealtimeChannel,
  usePublicRealtimeChannel,
  useRealtimeChannel,
} from '@/composables/useRealtimeChannel'
import { useRealtimeSessionBinding } from '@/composables/useRealtimeSessionBinding'
import { CLOSE_TOKEN_EXPIRED } from '@/runtime/realtimeConnection'
import { hasPublicTicket, setPublicTicket } from '@/runtime/realtimeCredential'
import {
  REALTIME_AUTH_EXPIRED_CLOSE_CODE,
  REALTIME_AUTH_SUBPROTOCOL as AUTH_SUBPROTOCOL,
  REALTIME_PUBLIC_GRANT_CLOSE_CODE,
  REALTIME_PUBLIC_SUBPROTOCOL as PUBLIC_SUBPROTOCOL,
} from '@dt/contracts'

import * as authApi from '@/api/auth'
import { TransportError } from '@/api/client'
import { STORAGE_KEYS } from '@/features/auth/tokenStore'
import { resetEmbedContext } from '@/features/embed/context'
import { useAuthStore } from '@/stores/auth'
import { createPointSubscribe } from '@/runtime/pointStream'

/** 模拟 WebSocket 事件监听回调类型。 */
type Listener = (event: unknown) => void

/** 记录构造参数与发送帧的模拟 WebSocket 实现。 */
class FakeSocket {
  static instances: FakeSocket[] = []
  static readonly OPEN = 1 // 模拟连接已打开状态码

  readyState = FakeSocket.OPEN
  sent: string[] = []
  closed = false
  private listeners = new Map<string, Listener[]>()

  /**
   * 创建模拟连接并登记到实例列表。
   * @param url 连接地址
   * @param protocols 握手子协议列表
   */
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.instances.push(this)
  }

  /**
   * 注册指定事件类型的监听回调。
   * @param type 事件类型
   * @param handler 监听回调函数
   */
  addEventListener(type: string, handler: Listener): void {
    const bucket = this.listeners.get(type) ?? []
    bucket.push(handler)
    this.listeners.set(type, bucket)
  }

  /**
   * 记录一条发送出去的消息文本。
   * @param text 待发送的文本消息
   */
  send(text: string): void {
    this.sent.push(text)
  }

  /** 标记当前模拟连接为已关闭。 */
  close(): void {
    this.closed = true
  }

  /**
   * 向已注册监听器派发模拟事件。
   * @param type 事件类型
   * @param event 事件载荷对象
   */
  emit(type: string, event: unknown = {}): void {
    for (const handler of this.listeners.get(type) ?? []) handler(event)
  }
}

/** 返回最近一次创建的模拟 WebSocket 实例。 */
function latest(): FakeSocket {
  const socket = FakeSocket.instances.at(-1)
  if (socket === undefined) throw new Error('还没有建立过连接')
  return socket
}

/**
 * 构造一条符合实时通道契约的数据帧 JSON 字符串。
 * @param topic 主题名称
 * @param payload 业务载荷
 * @param seq 帧序号
 */
function dataFrame(topic: string, payload: unknown, seq = 1): string {
  return JSON.stringify({
    type: 'data',
    topic,
    ts: '2026-08-14T09:30:00.000Z',
    seq,
    payload,
    trace_id: '0af7651916cd43dd8448eb211c80319c',
  })
}

/**
 * 提取指定动作已发送消息中的主题名称列表。
 * @param socket 模拟 WebSocket 实例
 * @param action 动作名称
 */
function sentTopics(socket: FakeSocket, action: string): string[] {
  return socket.sent
    .map((raw) => JSON.parse(raw) as Record<string, unknown>)
    .filter((message) => message['action'] === action)
    .map((message) => String(message['topic']))
}

/**
 * 构造单点位正常样本载荷。
 * @param value 点位数值
 */
function pointPayload(value: number) {
  return {
    items: [
      { nodeKey: 's:1', state: 'ok', value, timestampMs: 10, quality: 'good' },
    ],
  }
}

beforeEach(() => {
  resetEmbedContext()
  vi.useFakeTimers()
  setActivePinia(createPinia())
  localStorage.setItem(STORAGE_KEYS.accessToken, 'tok-1')
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
})

afterEach(() => {
  closeRealtimeChannel()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  localStorage.clear()
  resetEmbedContext()
})

/** 实时通道基础连接、订阅分发与重连退避测试。 */
describe('实时通道', () => {
  /** 验证握手子协议包含鉴权标记与访问令牌。 */
  it('⚠ 握手报两个子协议：标记在前、token 在后', () => {
    useRealtimeChannel()
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-1'])
  })

  /** 验证 HTTP 页面使用 WS 协议建立连接。 */
  it('HTTP 页面使用 WS 连接实时通道', () => {
    useRealtimeChannel()
    expect(latest().url).toBe('ws://localhost:3000/api/v1/realtime/ws')
  })

  /** 验证 HTTPS 页面使用 WSS 协议建立连接。 */
  it('HTTPS 页面使用 WSS 连接实时通道', () => {
    vi.stubGlobal('window', {
      location: { protocol: 'https:', host: 'secure.example.test' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    useRealtimeChannel()
    expect(latest().url).toBe('wss://secure.example.test/api/v1/realtime/ws')
  })

  /** 验证缺少访问令牌时不建立连接。 */
  it('没有令牌时不连——连上也订不到任何主题', () => {
    localStorage.removeItem(STORAGE_KEYS.accessToken)
    useRealtimeChannel()
    expect(FakeSocket.instances).toHaveLength(0)
  })

  /** 验证嵌入态使用交换后的短期访问令牌进行握手。 */
  it('嵌入态握手使用换出的短期 access token，不把 API Key 交给 hub', async () => {
    vi.spyOn(authApi, 'createSessionFromApiKey').mockResolvedValue({
      token: {
        access_token: 'embed-access',
        token_type: 'bearer',
        expires_in_s: 300,
      },
      user: { permissions: ['dashboard:view'] } as never,
    })
    await useAuthStore().startEmbedSession('dtk_prefix_secret', 'emerald')

    useRealtimeChannel()

    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'embed-access'])
    expect(latest().protocols).not.toContain('dtk_prefix_secret')
  })

  /** 验证连接就绪后发送订阅并在最后一位订阅者离开时发送退订。 */
  it('订阅在连接就绪后发出，退订在最后一个订阅者走时发出', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const off = channel.subscribe('opcua:1', () => {})
    expect(sentTopics(latest(), 'subscribe')).toContain('opcua:1')
    off()
    expect(sentTopics(latest(), 'unsubscribe')).toContain('opcua:1')
  })

  /** 验证仍存在其他订阅者时不发送退订指令。 */
  it('⚠ 还有人在看时不退订', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const first = channel.subscribe('opcua:1', () => {})
    channel.subscribe('opcua:1', () => {})
    first()
    const unsubscribed = latest().sent.filter((item) =>
      item.includes('unsubscribe'),
    )
    expect(unsubscribed).toEqual([])
  })

  /** 验证收到的消息按主题分发给对应订阅者。 */
  it('推送按主题分发，别的主题收不到', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const mine: unknown[] = []
    const other: unknown[] = []
    channel.subscribe('opcua:1', (payload) => mine.push(payload))
    channel.subscribe('opcua:2', (payload) => other.push(payload))
    latest().emit('message', { data: dataFrame('opcua:1', { items: [1] }) })
    expect(mine).toEqual([{ items: [1] }])
    expect(other).toEqual([])
  })

  /** 验证格式异常的数据帧被忽略且不影响通道运行。 */
  it('坏帧不会掀翻分发', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const seen: unknown[] = []
    channel.subscribe('opcua:1', (payload) => seen.push(payload))
    latest().emit('message', { data: '{"topic":123}' })
    latest().emit('message', { data: '{"topic":"opcua:1"}' })
    expect(seen).toEqual([])
  })

  /** 验证重连成功后重新订阅既有主题。 */
  it('⚠ 重连后把已有订阅重订一遍', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    channel.subscribe('opcua:1', () => {})
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1000)
    latest().emit('open')
    expect(sentTopics(latest(), 'subscribe')).toContain('opcua:1')
  })

  /** 验证收到续签提示时刷新令牌并发送重认证指令。 */
  it('⚠ 收到 reauth_required 就刷新换票，不然到期必被 4001 关掉', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'refresh').mockImplementation(() => {
      auth.accessToken = 'tok-2'
      return Promise.resolve(true)
    })
    const channel = useRealtimeChannel()
    latest().emit('open')
    channel.subscribe('opcua:1', () => {})
    latest().emit('message', {
      data: JSON.stringify({ type: 'system', event: 'reauth_required' }),
    })
    await flushPromises()
    const actions = latest().sent.map(
      (raw) => (JSON.parse(raw) as Record<string, unknown>)['action'],
    )
    expect(actions).toContain('reauth')
  })

  /** 验证被服务端取消订阅的主题在重连后不会再次订阅。 */
  it('⚠ 服务端退掉的主题不许在重连时被重订', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    channel.subscribe('opcua:1', () => {})
    channel.subscribe('opcua:2', () => {})
    latest().emit('message', {
      data: JSON.stringify({
        type: 'system',
        event: 'unsubscribed',
        topic: 'opcua:1',
        reason: 'permission_revoked',
      }),
    })
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1000)
    latest().emit('open')
    const resubscribed = sentTopics(latest(), 'subscribe')
    expect(resubscribed).toContain('opcua:2')
    expect(resubscribed).not.toContain('opcua:1')
  })

  /** 验证被服务端取消订阅的主题不再接收推送消息。 */
  it('⚠ 被退掉的主题也不再收到推送', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const seen: unknown[] = []
    channel.subscribe('opcua:1', (payload) => seen.push(payload))
    latest().emit('message', {
      data: JSON.stringify({
        type: 'system',
        event: 'unsubscribed',
        topic: 'opcua:1',
        reason: 'permission_revoked',
      }),
    })
    latest().emit('message', { data: dataFrame('opcua:1', { items: [1] }) })
    expect(seen).toEqual([])
  })

  /** 验证握手被拒时停止自动重连。 */
  it('⚠ 握手被拒（1008）不再重连——换票没用，要回登录态', () => {
    useRealtimeChannel()
    latest().emit('close', { code: 1008 })
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  /** 验证连续断线重连遵循递增退避间隔。 */
  it('⚠ 重连退避：第二次要等更久', () => {
    useRealtimeChannel()
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(999)
    expect(FakeSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(2)

    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1999)
    expect(FakeSocket.instances).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(3)
  })

  /** 验证令牌过期关闭码复用契约常量。 */
  it('⚠ 关闭码取自契约包，不是就地再写一个 4001', () => {
    expect(CLOSE_TOKEN_EXPIRED).toBe(REALTIME_AUTH_EXPIRED_CLOSE_CODE)
  })

  /** 验证因令牌过期关闭后刷新成功会重置退避并使用新令牌重连。 */
  it('⚠ 票过期（4001）刷新成功后把退避重置——那是换票重连，不是网络故障', async () => {
    const auth = useAuthStore()
    vi.spyOn(auth, 'refresh').mockImplementation(() => {
      auth.accessToken = 'tok-2'
      return Promise.resolve(true)
    })
    useRealtimeChannel()
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1000)
    latest().emit('close', { code: CLOSE_TOKEN_EXPIRED })
    await flushPromises()
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.instances).toHaveLength(3)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-2'])
  })

  /** 验证非对象与空载荷帧均被安全跳过。 */
  it('非对象与 null 载荷都被跳过', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const seen: unknown[] = []
    channel.subscribe('opcua:1', (payload) => seen.push(payload))
    latest().emit('message', { data: '"just a string"' })
    latest().emit('message', { data: 'null' })
    latest().emit('message', {
      data: JSON.stringify({ topic: 'opcua:1', payload: null }),
    })
    expect(seen).toEqual([])
  })

  /** 验证连接存在时重复获取通道复用同一连接。 */
  it('已经连着时不重复建连', () => {
    useRealtimeChannel()
    useRealtimeChannel()
    expect(FakeSocket.instances).toHaveLength(1)
  })

  /** 验证重复退订已清理主题不会抛出异常。 */
  it('退订一个从没订过的主题是安全的', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const off = channel.subscribe('opcua:1', () => {})
    off()
    expect(() => off()).not.toThrow()
  })

  /** 验证无待执行重连定时器时关闭通道不会报错。 */
  it('没有待重连的定时器时关闭也安全', () => {
    useRealtimeChannel()
    expect(() => closeRealtimeChannel()).not.toThrow()
  })

  /** 验证主动关闭通道后即使触发关闭事件也不再重连。 */
  it('关闭通道后不再重连', () => {
    useRealtimeChannel()
    const socket = latest()
    closeRealtimeChannel()
    expect(socket.closed).toBe(true)
    socket.emit('close', { code: 1006 })
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.instances).toHaveLength(1)
  })
})

/** 实时通道与登录会话状态联动测试。 */
describe('跟随登录态', () => {
  /** 在独立作用域内绑定实时通道与会话状态并返回解绑函数。 */
  function bind(): () => void {
    const scope = effectScope()
    scope.run(() => useRealtimeSessionBinding())
    return () => scope.stop()
  }

  /**
   * 写入模拟当前登录用户标识到存储。
   * @param id 用户标识
   */
  function storeUser(id: string): void {
    localStorage.setItem(STORAGE_KEYS.user, JSON.stringify({ id }))
  }

  /** 模拟其他标签页清除凭证并触发页面回到前台事件。 */
  function logoutElsewhere(): void {
    localStorage.removeItem(STORAGE_KEYS.accessToken)
    document.dispatchEvent(new Event('visibilitychange'))
  }

  beforeEach(() => {
    storeUser('u-a')
    setActivePinia(createPinia())
  })

  /** 验证各种登出或清会话场景都会关闭当前连接。 */
  it.each([
    ['主动登出', () => void useAuthStore().logout()],
    ['401 清会话', () => useAuthStore().clear()],
    ['其他标签登出', logoutElsewhere],
  ])('%s 后关掉连接，不留给下一个账号', async (_name, endSession) => {
    const unbind = bind()
    useRealtimeChannel()
    const socket = latest()

    endSession()
    await nextTick()

    expect(socket.closed).toBe(true)
    unbind()
  })

  /** 验证切换账号后使用新账号令牌建立连接。 */
  it('换账号后用新账号的令牌重新握手', async () => {
    const unbind = bind()
    useRealtimeChannel()
    const auth = useAuthStore()

    auth.clear()
    await nextTick()
    auth.accessToken = 'tok-2'
    useRealtimeChannel()

    expect(FakeSocket.instances).toHaveLength(2)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-2'])
    unbind()
  })

  /** 验证其他标签页直接切换账号时关闭旧连接并改用新令牌重连。 */
  it('别的标签从 A 直接换成 B，不经过登出也要关掉 A 的连接', async () => {
    const unbind = bind()
    useRealtimeChannel()
    const socket = latest()

    localStorage.setItem(STORAGE_KEYS.accessToken, 'tok-b')
    storeUser('u-b')
    document.dispatchEvent(new Event('visibilitychange'))
    await nextTick()

    expect(socket.closed).toBe(true)
    useRealtimeChannel()
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-b'])
    unbind()
  })

  /** 验证同一账号令牌轮换不会中断现有连接。 */
  it('令牌轮换不断连接', async () => {
    const unbind = bind()
    useRealtimeChannel()
    const socket = latest()

    useAuthStore().accessToken = 'tok-2'
    await nextTick()

    expect(socket.closed).toBe(false)
    unbind()
  })

  /** 验证同一账号更新用户资料不会中断现有连接。 */
  it('同一账号换一份用户资料不断连接', async () => {
    const unbind = bind()
    useRealtimeChannel()
    const socket = latest()
    const auth = useAuthStore()

    auth.user = { id: 'u-a', permissions: ['dashboard:view'] } as never
    await nextTick()

    expect(socket.closed).toBe(false)
    unbind()
  })

  /** 验证用户资料从空变为同一账号时不会中断连接。 */
  it('用户资料从无到有不断连接', async () => {
    localStorage.removeItem(STORAGE_KEYS.user)
    setActivePinia(createPinia())
    const unbind = bind()
    useRealtimeChannel()
    const socket = latest()

    useAuthStore().user = { id: 'u-a' } as never
    await nextTick()

    expect(socket.closed).toBe(false)
    unbind()
  })

  /** 验证公开访问连接不受登录会话清空影响。 */
  it('公开连接不跟登录态走', async () => {
    const unbind = bind()
    usePublicRealtimeChannel('pub-1')
    const socket = latest()

    useAuthStore().clear()
    await nextTick()

    expect(socket.closed).toBe(false)
    unbind()
  })
})

/** 公开票据实时通道行为测试。 */
describe('公开链接', () => {
  /** 验证公开通道使用公开子协议与公开票据握手。 */
  it('⚠ 报的是公开标记与令牌本身，不是 access token', () => {
    usePublicRealtimeChannel('tok-public')
    expect(latest().protocols).toEqual([PUBLIC_SUBPROTOCOL, 'tok-public'])
  })

  /** 验证已登录状态下打开公开连接仍使用公开票据。 */
  it('⚠ 即使当前登录着也用公开票据：公开页订的是别名主题', () => {
    localStorage.setItem(STORAGE_KEYS.accessToken, 'tok-1')
    usePublicRealtimeChannel('tok-public')
    expect(latest().protocols[1]).toBe('tok-public')
  })

  /** 验证更换公开票据时关闭旧连接并使用新票据重连。 */
  it('换一枚票据要重连——授权在握手那一刻定死', () => {
    usePublicRealtimeChannel('tok-a')
    const first = latest()
    usePublicRealtimeChannel('tok-b')
    expect(first.closed).toBe(true)
    expect(latest().protocols).toEqual([PUBLIC_SUBPROTOCOL, 'tok-b'])
  })

  /** 验证重复使用相同公开票据时复用既有连接。 */
  it('⚠ 同一枚票据不重复建连', () => {
    usePublicRealtimeChannel('tok-a')
    usePublicRealtimeChannel('tok-a')
    expect(FakeSocket.instances).toHaveLength(1)
  })

  /** 验证公开授权关闭码会标记拒绝并仍按退避继续重试。 */
  it('⚠ 4003 是可重试的：撤回与「还没对账到」在客户端看来一样', () => {
    const channel = usePublicRealtimeChannel('tok-public')
    latest().emit('close', { code: REALTIME_PUBLIC_GRANT_CLOSE_CODE })
    expect(channel.isRejected.value).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.instances).toHaveLength(2)
  })

  /** 验证异常关闭计数按当前公开连接独立维护并在重连成功或换票时清零。 */
  it('异常关闭计数只归当前公开连接，成功接续和换票都清零', () => {
    const channel = usePublicRealtimeChannel('tok-a')
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1000)
    latest().emit('close', { code: 1006 })
    expect(channel.publicAbnormalCloses.value).toBe(2)

    vi.advanceTimersByTime(2000)
    latest().emit('open')
    expect(channel.publicAbnormalCloses.value).toBe(0)
    latest().emit('close', { code: 1006 })
    expect(channel.publicAbnormalCloses.value).toBe(1)

    const second = usePublicRealtimeChannel('tok-b')
    expect(second.publicAbnormalCloses.value).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(latest().protocols).toEqual([PUBLIC_SUBPROTOCOL, 'tok-b'])
    expect(FakeSocket.instances).toHaveLength(4)
  })

  /** 验证握手策略拒绝时标记被拒且不再重连。 */
  it('⚠ 1008 才是「别再连了」', () => {
    const channel = usePublicRealtimeChannel('tok-public')
    latest().emit('close', { code: 1008 })
    vi.advanceTimersByTime(60_000)
    expect(channel.isRejected.value).toBe(true)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  /** 验证公开连接重新打开后清除被拒状态。 */
  it('重新连上就把「被拒」这件事收回去', () => {
    const channel = usePublicRealtimeChannel('tok-public')
    latest().emit('close', { code: REALTIME_PUBLIC_GRANT_CLOSE_CODE })
    vi.advanceTimersByTime(1000)
    latest().emit('open')
    expect(channel.isRejected.value).toBe(false)
  })

  /** 验证关闭公开通道后清除公开票据以便后续恢复登录态连接。 */
  it('⚠ 关闭时票据也要清掉，否则回到登录态还在报公开子协议', () => {
    usePublicRealtimeChannel('tok-public')
    closeRealtimeChannel()
    localStorage.setItem(STORAGE_KEYS.accessToken, 'tok-1')

    useRealtimeChannel()

    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-1'])
  })
})

/** 画布点位初值缓存与快照补偿测试。 */
describe('画布初值', () => {
  /** 验证多个视图共享已收到的点位初值并持续接收后续更新。 */
  it('不同视图取到的通道共享初值，后续变化仍推给每个视图', () => {
    const first = vi.fn()
    createPointSubscribe(useRealtimeChannel(), () => 'dashboard:d1')(
      ['s:1'],
      first,
    )
    latest().emit('open')
    latest().emit('message', {
      data: dataFrame('dashboard:d1', pointPayload(21)),
    })
    latest().sent = []
    const second = vi.fn()
    createPointSubscribe(useRealtimeChannel(), () => 'dashboard:d1')(
      ['s:1'],
      second,
    )

    expect(second).toHaveBeenCalledWith('s:1', {
      state: 'ok',
      value: 21,
      timestampMs: 10,
      quality: 'good',
    })
    expect(latest().sent).toEqual([])
    latest().emit('message', {
      data: dataFrame('dashboard:d1', pointPayload(22), 2),
    })
    expect(first).toHaveBeenLastCalledWith(
      's:1',
      expect.objectContaining({ value: 22 }),
    )
    expect(second).toHaveBeenLastCalledWith(
      's:1',
      expect.objectContaining({ value: 22 }),
    )
  })

  /** 验证缺少初值时触发重订阅并在补发到达后推送给全部视图。 */
  it('缺少初值时更新订阅身份，补发到来后已有视图也继续收到', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const subscribe = createPointSubscribe(channel, () => 'dashboard:d1')
    const first = vi.fn()
    subscribe(['s:1'], first)
    latest().sent = []
    const second = vi.fn()
    subscribe(['s:1'], second)
    subscribe(['s:1'], vi.fn())

    expect(latest().sent.map((raw): unknown => JSON.parse(raw))).toEqual([
      {
        action: 'unsubscribe',
        topic: 'dashboard:d1',
        req_id: expect.any(String),
      },
      {
        action: 'subscribe',
        topic: 'dashboard:d1',
        req_id: expect.any(String),
      },
    ])
    latest().emit('message', {
      data: dataFrame('dashboard:d1', pointPayload(23)),
    })
    expect(first).toHaveBeenCalledWith(
      's:1',
      expect.objectContaining({ value: 23 }),
    )
    expect(second).toHaveBeenCalledWith(
      's:1',
      expect.objectContaining({ value: 23 }),
    )
  })

  /** 验证连接未就绪或无订阅者时不发送快照补发请求。 */
  it('连接未就绪或无人订阅时不发补发请求', () => {
    const channel = useRealtimeChannel()
    channel.requestSnapshot('dashboard:unknown')
    channel.subscribe('dashboard:d1', () => undefined)
    latest().sent = []
    latest().readyState = 0
    channel.requestSnapshot('dashboard:d1')
    expect(latest().sent).toEqual([])
  })

  /** 验证断线后清空旧快照且旧连接迟到事件不会污染重连后状态。 */
  it('断线后新视图不读旧快照，旧连接迟到的事件不能污染重连结果', () => {
    const channel = useRealtimeChannel()
    const subscribe = createPointSubscribe(channel, () => 'dashboard:d1')
    subscribe(['s:1'], vi.fn())
    latest().emit('open')
    const oldSocket = latest()
    oldSocket.emit('message', {
      data: dataFrame('dashboard:d1', pointPayload(21)),
    })
    oldSocket.emit('close', { code: 1006 })
    const seen = vi.fn()
    subscribe(['s:1'], seen)
    expect(seen).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    latest().emit('open')
    latest().emit('message', {
      data: dataFrame('dashboard:d1', pointPayload(24)),
    })
    seen.mockClear()

    oldSocket.emit('message', {
      data: dataFrame('dashboard:d1', pointPayload(21)),
    })
    oldSocket.emit('open')
    oldSocket.emit('close', { code: 1006 })
    expect(channel.connectionState.value).toBe('open')
    expect(seen).not.toHaveBeenCalled()
    subscribe(['s:1'], seen)
    expect(seen).toHaveBeenCalledWith(
      's:1',
      expect.objectContaining({ value: 24 }),
    )
  })

  /** 验证关闭会话时清空已缓存初值。 */
  it('关闭会话清空初值，再登录不能沿用上一条连接的值', () => {
    const subscribe = createPointSubscribe(
      useRealtimeChannel(),
      () => 'dashboard:d1',
    )
    subscribe(['s:1'], vi.fn())
    latest().emit('open')
    latest().emit('message', {
      data: dataFrame('dashboard:d1', pointPayload(21)),
    })
    closeRealtimeChannel()

    const seen = vi.fn()
    createPointSubscribe(useRealtimeChannel(), () => 'dashboard:d1')(
      ['s:1'],
      seen,
    )
    expect(seen).not.toHaveBeenCalled()
  })

  /** 验证切换公开票据时清空初值并屏蔽旧连接推送。 */
  it('切换公开凭据清空初值，旧票据连接不能再推数据', () => {
    const channel = usePublicRealtimeChannel('ticket-a')
    const subscribe = createPointSubscribe(channel, () => 'public:ticket-a')
    subscribe(['s:1'], vi.fn())
    latest().emit('open')
    const oldSocket = latest()
    oldSocket.emit('message', {
      data: dataFrame('public:ticket-a', pointPayload(21)),
    })
    usePublicRealtimeChannel('ticket-b')
    const seen = vi.fn()
    subscribe(['s:1'], seen)
    oldSocket.emit('message', {
      data: dataFrame('public:ticket-a', pointPayload(21)),
    })
    expect(seen).not.toHaveBeenCalled()
  })
})

/** 实时通道连接状态机测试。 */
describe('连接态', () => {
  /** 验证缺少凭证时连接状态为关闭。 */
  it('还没有凭据时是 closed，不是 connecting', () => {
    localStorage.removeItem(STORAGE_KEYS.accessToken)
    const channel = useRealtimeChannel()
    expect(channel.connectionState.value).toBe('closed')
  })

  /** 验证建连过程中为连接中并在打开后变为已打开状态。 */
  it('握手中是 connecting，连上是 open', () => {
    const channel = useRealtimeChannel()
    expect(channel.connectionState.value).toBe('connecting')
    latest().emit('open')
    expect(channel.connectionState.value).toBe('open')
  })

  /** 验证连接断开时立即切换为重连中状态。 */
  it('⚠ 断了立刻是 reconnecting，不等退避到点', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    latest().emit('close', { code: 1006 })
    expect(channel.connectionState.value).toBe('reconnecting')
  })

  /** 验证重连等待期间状态保持为重连中。 */
  it('⚠ 重连期间不退回 connecting：那是「还没连上过」的说法', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1000)
    expect(channel.connectionState.value).toBe('reconnecting')
  })

  /** 验证重连成功后连接状态恢复为已打开。 */
  it('重连上了回到 open', () => {
    const channel = useRealtimeChannel()
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1000)
    latest().emit('open')
    expect(channel.connectionState.value).toBe('open')
  })

  /** 验证握手被拒后连接状态变为错误。 */
  it('⚠ 握手被拒（1008）是 error：不再重连，也不许停在 open', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    latest().emit('close', { code: 1008 })
    expect(channel.connectionState.value).toBe('error')
  })

  /** 验证主动关闭连接后状态为已关闭。 */
  it('主动关掉是 closed', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    closeRealtimeChannel()
    expect(channel.connectionState.value).toBe('closed')
  })

  /** 验证连接布尔标记与已打开状态保持一致。 */
  it('⚠ isConnected 是从连接态派生的，只有 open 算连上', () => {
    const channel = useRealtimeChannel()
    expect(channel.isConnected.value).toBe(false)
    latest().emit('open')
    expect(channel.isConnected.value).toBe(true)
    latest().emit('close', { code: 1006 })
    expect(channel.isConnected.value).toBe(false)
  })

  /** 验证更换公开票据重连时状态进入连接中。 */
  it('换一枚公开票据重连时先回到 closed，再重新握手', () => {
    usePublicRealtimeChannel('tok-a')
    latest().emit('open')
    const channel = usePublicRealtimeChannel('tok-b')
    expect(channel.connectionState.value).toBe('connecting')
  })
})

/** 令牌续期、序号校验、错误处理与空票据可靠性测试。 */
describe('令牌续期、序号保护与空票据可靠性', () => {
  /** 验证收到续签提示时先刷新令牌再发送新令牌。 */
  it('登录态收到 reauth_required 时先异步刷新令牌，再以新鲜 accessToken 发送 reauth', async () => {
    const auth = useAuthStore()
    const refresh = vi.spyOn(auth, 'refresh').mockImplementation(() => {
      auth.accessToken = 'tok-fresh'
      return Promise.resolve(true)
    })
    useRealtimeChannel()
    latest().emit('open')

    latest().emit('message', {
      data: JSON.stringify({ type: 'system', event: 'reauth_required' }),
    })
    await flushPromises()

    expect(refresh).toHaveBeenCalledTimes(1)
    const reauths = latest()
      .sent.map((raw) => JSON.parse(raw) as Record<string, unknown>)
      .filter((msg) => msg['action'] === 'reauth')
    expect(reauths).toHaveLength(1)
    expect(reauths[0]?.['token']).toBe('tok-fresh')
  })

  /** 验证令牌过期关闭时刷新成功即重连且刷新明确失败后停止重连。 */
  it('登录态遇 4001 关闭时先刷新令牌再用新令牌重连，刷新明确失败则停止重连', async () => {
    const auth = useAuthStore()
    const refresh = vi
      .spyOn(auth, 'refresh')
      .mockImplementationOnce(() => {
        auth.accessToken = 'tok-2'
        return Promise.resolve(true)
      })
      .mockResolvedValueOnce(false)
    const channel = useRealtimeChannel()
    latest().emit('open')

    latest().emit('close', { code: CLOSE_TOKEN_EXPIRED })
    await flushPromises()
    expect(refresh).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-2'])

    latest().emit('close', { code: CLOSE_TOKEN_EXPIRED })
    await flushPromises()
    expect(refresh).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(channel.connectionState.value).toBe('error')
  })

  /** 验证重复与乱序帧被丢弃且序号缺口会按节流窗口触发快照补偿。 */
  it('同主题重复与乱序帧（seq <= lastSeq）丢弃，出现缺口（seq > lastSeq + 1）触发节流快照补偿', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const seen: unknown[] = []
    channel.subscribe('dashboard:d1', (payload) => seen.push(payload))
    latest().sent = []

    latest().emit('message', { data: dataFrame('dashboard:d1', { v: 1 }, 5) })
    latest().emit('message', { data: dataFrame('dashboard:d1', { v: 0 }, 5) })
    latest().emit('message', { data: dataFrame('dashboard:d1', { v: -1 }, 4) })
    expect(seen).toEqual([{ v: 1 }])

    latest().emit('message', { data: dataFrame('dashboard:d1', { v: 2 }, 8) })
    expect(seen).toEqual([{ v: 1 }, { v: 2 }])
    expect(sentTopics(latest(), 'unsubscribe')).toEqual(['dashboard:d1'])
    expect(sentTopics(latest(), 'subscribe')).toEqual(['dashboard:d1'])

    latest().sent = []
    latest().emit('message', { data: dataFrame('dashboard:d1', { v: 3 }, 12) })
    expect(sentTopics(latest(), 'subscribe')).toEqual([])
  })

  /** 验证服务端错误控制帧按请求标识转发给对应订阅者。 */
  it('服务端下发 error 控制帧时按 req_id 透传给对应主题订阅者', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const onError = vi.fn()
    const handler = Object.assign(() => undefined, { onError })
    channel.subscribe('dashboard:d1', handler)
    const subscribeMsg = JSON.parse(latest().sent[0] ?? '{}') as Record<
      string,
      unknown
    >
    const reqId = String(subscribeMsg['req_id'])

    latest().emit('message', {
      data: JSON.stringify({
        type: 'error',
        req_id: reqId,
        code: 42005,
        message: '无权限订阅该主题',
      }),
    })

    expect(onError).toHaveBeenCalledWith({
      type: 'error',
      req_id: reqId,
      code: 42005,
      message: '无权限订阅该主题',
    })
  })

  /** 验证空或纯空白公开票据会被规范化且不会发起连接。 */
  it('空字符串或空白公开票据规范化为 null 且不发起空子协议握手', () => {
    expect(setPublicTicket('')).toBe(false)
    expect(hasPublicTicket()).toBe(false)
    expect(setPublicTicket('   ')).toBe(false)
    expect(hasPublicTicket()).toBe(false)

    const emptyChannel = usePublicRealtimeChannel('')
    expect(emptyChannel.connectionState.value).toBe('closed')
    expect(FakeSocket.instances).toHaveLength(0)

    usePublicRealtimeChannel('tok-pub')
    const opened = latest()
    expect(opened.protocols).toEqual([PUBLIC_SUBPROTOCOL, 'tok-pub'])
    usePublicRealtimeChannel('   ')
    expect(opened.closed).toBe(true)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  /** 验证公开票据模式下续签提示与过期关闭不会触发登录态令牌刷新。 */
  it('公开票据模式遇 reauth_required 与 4001 时保持原票据，不触发登录态 refresh', async () => {
    const auth = useAuthStore()
    const refresh = vi.spyOn(auth, 'refresh')
    usePublicRealtimeChannel('pub-ticket')
    latest().emit('open')

    latest().emit('message', {
      data: JSON.stringify({ type: 'system', event: 'reauth_required' }),
    })
    const reauths = latest()
      .sent.map((raw) => JSON.parse(raw) as Record<string, unknown>)
      .filter((msg) => msg['action'] === 'reauth')
    expect(reauths).toHaveLength(1)
    expect(reauths[0]?.['token']).toBe('pub-ticket')
    expect(refresh).not.toHaveBeenCalled()

    latest().emit('close', { code: CLOSE_TOKEN_EXPIRED })
    await flushPromises()
    expect(refresh).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(latest().protocols).toEqual([PUBLIC_SUBPROTOCOL, 'pub-ticket'])
  })

  /** 验证刷新令牌遇网络错误时会等待重试并在恢复后使用新令牌重连。 */
  it('4001 刷新撞上网络抖动时不携过期票重连也不永久停连，恢复后用新票重连', async () => {
    localStorage.setItem(STORAGE_KEYS.refreshToken, 'ref-1')
    setActivePinia(createPinia())
    const refreshApi = vi
      .spyOn(authApi, 'refreshSession')
      .mockRejectedValueOnce(new TransportError(0, '无法连接服务器'))
      .mockResolvedValueOnce({
        token: {
          access_token: 'tok-recovered',
          refresh_token: 'ref-2',
          token_type: 'bearer',
          expires_in_s: 900,
        },
        user: { id: 'u1', username: 'admin', permissions: [] } as never,
      })

    const channel = useRealtimeChannel()
    latest().emit('open')
    latest().emit('close', { code: CLOSE_TOKEN_EXPIRED })
    await flushPromises()

    expect(refreshApi).toHaveBeenCalledTimes(1)
    expect(channel.connectionState.value).toBe('reconnecting')
    expect(FakeSocket.instances).toHaveLength(1)

    useRealtimeChannel()
    expect(FakeSocket.instances).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(refreshApi).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-recovered'])
  })

  /** 验证刷新进行期间关闭通道后不再发起新连接。 */
  it('4001 刷新在途期间主动关闭通道后，不再建立新连接', async () => {
    /** 结束挂起的模拟令牌刷新 Promise。 */
    let finishRefresh: (ok: boolean) => void = () => undefined
    const auth = useAuthStore()
    vi.spyOn(auth, 'refresh').mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finishRefresh = resolve
        }),
    )
    useRealtimeChannel()
    latest().emit('open')
    latest().emit('close', { code: CLOSE_TOKEN_EXPIRED })

    closeRealtimeChannel()
    finishRefresh(true)
    await flushPromises()
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  /** 验证连续公开授权拒绝会递增计数且在连接成功时复位并在换票时清零。 */
  it('连续 4003 递增 rejectedCount，成功 open 复位 isRejected，换票与关闭清零计数', () => {
    const channel = usePublicRealtimeChannel('tok-a')
    latest().emit('close', { code: REALTIME_PUBLIC_GRANT_CLOSE_CODE })
    expect(channel.isRejected.value).toBe(true)
    expect(channel.rejectedCount.value).toBe(1)

    vi.advanceTimersByTime(1_000)
    latest().emit('close', { code: REALTIME_PUBLIC_GRANT_CLOSE_CODE })
    expect(channel.isRejected.value).toBe(true)
    expect(channel.rejectedCount.value).toBe(2)

    vi.advanceTimersByTime(2_000)
    latest().emit('open')
    expect(channel.isRejected.value).toBe(false)
    expect(channel.rejectedCount.value).toBe(2)

    const switched = usePublicRealtimeChannel('tok-b')
    expect(switched.rejectedCount.value).toBe(0)
  })

  /** 验证通道级错误监听接收连接级与主题级错误且退订后清理对应状态。 */
  it('通道级 onError 接收连接级与主题级错误帧，退订后清理序号基线与错误监听', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const seenErrors: unknown[] = []
    const offError = channel.onError((frame, topic) => {
      seenErrors.push([frame, topic])
    })

    const payloads: unknown[] = []
    const offSub = channel.subscribe('dashboard:d1', (payload) =>
      payloads.push(payload),
    )
    const reqId = String(
      (JSON.parse(latest().sent[0] ?? '{}') as Record<string, unknown>)[
        'req_id'
      ],
    )
    latest().emit('message', {
      data: JSON.stringify({ type: 'ack', req_id: reqId, action: 'subscribe' }),
    })
    latest().emit('message', {
      data: JSON.stringify({ type: 'error', message: '坏帧' }),
    })
    expect(seenErrors).toEqual([
      [{ type: 'error', message: '坏帧' }, undefined],
    ])

    latest().emit('message', { data: dataFrame('dashboard:d1', { v: 1 }, 10) })
    offSub()
    channel.subscribe('dashboard:d1', (payload) => payloads.push(payload))
    latest().emit('message', { data: dataFrame('dashboard:d1', { v: 2 }, 1) })
    expect(payloads).toEqual([{ v: 1 }, { v: 2 }])

    offError()
    latest().emit('message', {
      data: JSON.stringify({ type: 'error', message: '已退订不再收' }),
    })
    expect(seenErrors).toHaveLength(1)
  })

  /** 验证异常断线重连发现令牌已过期时先刷新令牌再握手。 */
  it('1006/1012/1013 重连时 JWT 已过期会先刷新令牌再握手，绝不携过期票拨号', async () => {
    /**
     * 构造带指定过期时间戳的测试 JWT 字符串。
     * @param expSeconds 过期时间戳（秒）
     */
    const makeJwt = (expSeconds: number): string => {
      const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      const payload = btoa(JSON.stringify({ exp: expSeconds }))
      return `${header}.${payload}.sig`
    }
    const nowSec = Math.floor(Date.now() / 1000)
    const expiringJwt = makeJwt(nowSec + 120)
    const freshJwt = makeJwt(nowSec + 3600)
    const auth = useAuthStore()
    auth.accessToken = expiringJwt
    const refresh = vi.spyOn(auth, 'refresh').mockImplementation(() => {
      auth.accessToken = freshJwt
      return Promise.resolve(true)
    })

    const channel = useRealtimeChannel()
    expect(FakeSocket.instances).toHaveLength(1)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, expiringJwt])
    latest().emit('open')

    vi.setSystemTime(Date.now() + 180_000)
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1_000)
    expect(FakeSocket.instances).toHaveLength(1)
    expect(channel.connectionState.value).toBe('reconnecting')
    await flushPromises()
    expect(refresh).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1_000)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, freshJwt])
  })

  /** 验证刷新重试待决期间不会携带旧令牌建连并在恢复后自动重连。 */
  it('刷新重试待决期间重连不会携旧票拨号，刷新恢复后自动连上', async () => {
    const auth = useAuthStore()
    auth.isRefreshRetryPending = true
    const refresh = vi.spyOn(auth, 'refresh').mockImplementation(() => {
      auth.isRefreshRetryPending = false
      auth.accessToken = 'tok-recovered'
      return Promise.resolve(true)
    })

    const channel = useRealtimeChannel()
    expect(FakeSocket.instances).toHaveLength(0)
    expect(channel.connectionState.value).toBe('reconnecting')
    await flushPromises()
    expect(refresh).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1_000)
    expect(FakeSocket.instances).toHaveLength(1)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-recovered'])
  })

  /** 验证握手被拒进入错误态后收到新令牌可自动恢复连接并重订主题。 */
  it('1008 停在 error 后，新 accessToken 到达时通过会话绑定自动恢复连接且重订主题', async () => {
    const auth = useAuthStore()
    const scope = effectScope()
    scope.run(() => useRealtimeSessionBinding())
    try {
      const channel = useRealtimeChannel()
      channel.subscribe('opcua:1', () => {})
      latest().emit('close', { code: 1008 })
      expect(channel.connectionState.value).toBe('error')
      expect(FakeSocket.instances).toHaveLength(1)

      auth.accessToken = 'tok-1'
      await nextTick()
      expect(FakeSocket.instances).toHaveLength(1)

      auth.accessToken = 'tok-fresh-after-1008'
      await nextTick()
      expect(FakeSocket.instances).toHaveLength(2)
      expect(latest().protocols).toEqual([
        AUTH_SUBPROTOCOL,
        'tok-fresh-after-1008',
      ])
      latest().emit('open')
      expect(channel.connectionState.value).toBe('open')
      expect(sentTopics(latest(), 'subscribe')).toContain('opcua:1')

      auth.accessToken = 'tok-rotated-while-open'
      await nextTick()
      expect(FakeSocket.instances).toHaveLength(2)
      expect(latest().closed).toBe(false)
    } finally {
      scope.stop()
    }
  })

  /** 验证连接打开后未收到业务帧即被关闭时保留指数退避，收到帧后才复位。 */
  it('BUG-030: 服务端 accept 后立即以 1013/4029/4003 关闭时保留指数退避，不归零空转', () => {
    useRealtimeChannel()
    latest().emit('open')
    latest().emit('close', { code: 1013 })
    vi.advanceTimersByTime(999)
    expect(FakeSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(2)

    latest().emit('open')
    latest().emit('close', { code: 4029 })
    vi.advanceTimersByTime(1999)
    expect(FakeSocket.instances).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(3)

    latest().emit('open')
    latest().emit('message', {
      data: JSON.stringify({ type: 'system', event: 'connected' }),
    })
    latest().emit('close', { code: 1013 })
    vi.advanceTimersByTime(999)
    expect(FakeSocket.instances).toHaveLength(3)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(4)
  })
})
