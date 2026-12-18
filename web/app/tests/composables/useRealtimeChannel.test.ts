/**
 * @fileoverview 实时通道的行为契约。
 *
 * 这个文件守的是四条**只有在现场才会暴露**的事：
 * 1. 握手必须报两个子协议（`dt.auth` + token）——浏览器不允许自定义头，
 *    少一个就永远连不上，而错误只是一句「握手失败」。
 * 2. 重连后必须把已有订阅**重订一遍**：连上了却收不到数据是最难查的一种。
 * 3. 最后一个订阅者走了才退订：还有人在看时退订，另一半页面会静默停更。
 * 4. 重连要退避：不退避的话 hub 一挂，全站客户端会一起打它。
 * 5. 连接态要照实说：模块的「数据可能过期」全靠它，说错了屏上就在拿旧值冒充实时。
 */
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
import { STORAGE_KEYS } from '@dt/security'

import * as authApi from '@/api/auth'
import { TransportError } from '@/api/client'
import { resetEmbedContext } from '@/features/embed/context'
import { useAuthStore } from '@/stores/auth'
import { createPointSubscribe } from '@/runtime/pointStream'

type Listener = (event: unknown) => void

/** 记下每次构造与发送的假 WebSocket。 */
class FakeSocket {
  static instances: FakeSocket[] = []
  static readonly OPEN = 1

  readyState = FakeSocket.OPEN
  sent: string[] = []
  closed = false
  private listeners = new Map<string, Listener[]>()

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.instances.push(this)
  }

  addEventListener(type: string, handler: Listener): void {
    const bucket = this.listeners.get(type) ?? []
    bucket.push(handler)
    this.listeners.set(type, bucket)
  }

  send(text: string): void {
    this.sent.push(text)
  }

  close(): void {
    this.closed = true
  }

  emit(type: string, event: unknown = {}): void {
    for (const handler of this.listeners.get(type) ?? []) handler(event)
  }
}

function latest(): FakeSocket {
  const socket = FakeSocket.instances.at(-1)
  if (socket === undefined) throw new Error('还没有建立过连接')
  return socket
}

/**
 * 一条载荷帧，字段照 hub 的 `publisher.py::_envelope` 拼全。
 *
 * ⚠ 别在用例里手搓半截帧：少了 `ts`/`seq` 的帧 hub 根本发不出来，
 * 拿它测「分发」等于在测一条现实中不存在的路径。
 * Args: topic, payload。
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

/** 取最近一次发出的 `subscribe` 动作里的 topic。 */
function sentTopics(socket: FakeSocket, action: string): string[] {
  return socket.sent
    .map((raw) => JSON.parse(raw) as Record<string, unknown>)
    .filter((message) => message['action'] === action)
    .map((message) => String(message['topic']))
}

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

describe('实时通道', () => {
  it('⚠ 握手报两个子协议：标记在前、token 在后', () => {
    useRealtimeChannel()
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-1'])
  })

  it('HTTP 页面使用 WS 连接实时通道', () => {
    useRealtimeChannel()
    expect(latest().url).toBe('ws://localhost:3000/api/v1/realtime/ws')
  })

  it('HTTPS 页面使用 WSS 连接实时通道', () => {
    vi.stubGlobal('window', {
      location: { protocol: 'https:', host: 'secure.example.test' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    useRealtimeChannel()
    expect(latest().url).toBe('wss://secure.example.test/api/v1/realtime/ws')
  })

  it('没有令牌时不连——连上也订不到任何主题', () => {
    localStorage.removeItem(STORAGE_KEYS.accessToken)
    useRealtimeChannel()
    expect(FakeSocket.instances).toHaveLength(0)
  })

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

  it('订阅在连接就绪后发出，退订在最后一个订阅者走时发出', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const off = channel.subscribe('opcua:1', () => {})
    expect(sentTopics(latest(), 'subscribe')).toContain('opcua:1')
    off()
    expect(sentTopics(latest(), 'unsubscribe')).toContain('opcua:1')
  })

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

  it('坏帧不会掀翻分发', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const seen: unknown[] = []
    channel.subscribe('opcua:1', (payload) => seen.push(payload))
    latest().emit('message', { data: '{"topic":123}' })
    latest().emit('message', { data: '{"topic":"opcua:1"}' })
    expect(seen).toEqual([])
  })

  it('⚠ 重连后把已有订阅重订一遍', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    channel.subscribe('opcua:1', () => {})
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1000)
    latest().emit('open')
    expect(sentTopics(latest(), 'subscribe')).toContain('opcua:1')
  })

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

  it('⚠ 服务端退掉的主题不许在重连时被重订', () => {
    // 权限被收回后 hub 单方面退订；本地不删的话，每次重连都会再订一次
    // 同一个必然被拒的主题，而本地还以为自己订着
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

  it('⚠ 握手被拒（1008）不再重连——换票没用，要回登录态', () => {
    // 拿同一张验不过的票重试，只会打满退避上限空转
    useRealtimeChannel()
    latest().emit('close', { code: 1008 })
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.instances).toHaveLength(1)
  })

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

  it('⚠ 关闭码取自契约包，不是就地再写一个 4001', () => {
    expect(CLOSE_TOKEN_EXPIRED).toBe(REALTIME_AUTH_EXPIRED_CLOSE_CODE)
  })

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
    // 退避被重置回起点，1 秒后用新票重连
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.instances).toHaveLength(3)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-2'])
  })

  it('非对象与 null 载荷都被跳过', () => {
    // ⚠ 帧来自另一个服务：形状变了只能跳过，不能让分发循环崩掉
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

  it('已经连着时不重复建连', () => {
    // ⚠ 一个应用一条连接：每次调用都建一条的话，切页面会反复握手
    useRealtimeChannel()
    useRealtimeChannel()
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('退订一个从没订过的主题是安全的', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    const off = channel.subscribe('opcua:1', () => {})
    off()
    // 再退一次：桶已经没了，不该抛
    expect(() => off()).not.toThrow()
  })

  it('没有待重连的定时器时关闭也安全', () => {
    useRealtimeChannel()
    expect(() => closeRealtimeChannel()).not.toThrow()
  })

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

describe('跟随登录态', () => {
  function bind(): () => void {
    const scope = effectScope()
    scope.run(() => useRealtimeSessionBinding())
    return () => scope.stop()
  }

  function storeUser(id: string): void {
    localStorage.setItem(STORAGE_KEYS.user, JSON.stringify({ id }))
  }

  /** 别的标签登出：存储被清，回到前台时跟上。 */
  function logoutElsewhere(): void {
    localStorage.removeItem(STORAGE_KEYS.accessToken)
    document.dispatchEvent(new Event('visibilitychange'))
  }

  beforeEach(() => {
    storeUser('u-a')
    setActivePinia(createPinia())
  })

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

  it('令牌轮换不断连接', async () => {
    const unbind = bind()
    useRealtimeChannel()
    const socket = latest()

    useAuthStore().accessToken = 'tok-2'
    await nextTick()

    expect(socket.closed).toBe(false)
    unbind()
  })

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

describe('公开链接', () => {
  it('⚠ 报的是公开标记与令牌本身，不是 access token', () => {
    usePublicRealtimeChannel('tok-public')
    expect(latest().protocols).toEqual([PUBLIC_SUBPROTOCOL, 'tok-public'])
  })

  it('⚠ 即使当前登录着也用公开票据：公开页订的是别名主题', () => {
    // 拿登录态的票去握手会连上，但那条连接订别名主题一律被拒——表现是
    // 「连着、没有值」，而排查会一路走到后端去
    localStorage.setItem(STORAGE_KEYS.accessToken, 'tok-1')
    usePublicRealtimeChannel('tok-public')
    expect(latest().protocols[1]).toBe('tok-public')
  })

  it('换一枚票据要重连——授权在握手那一刻定死', () => {
    usePublicRealtimeChannel('tok-a')
    const first = latest()
    usePublicRealtimeChannel('tok-b')
    expect(first.closed).toBe(true)
    expect(latest().protocols).toEqual([PUBLIC_SUBPROTOCOL, 'tok-b'])
  })

  it('⚠ 同一枚票据不重复建连', () => {
    usePublicRealtimeChannel('tok-a')
    usePublicRealtimeChannel('tok-a')
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('⚠ 4003 是可重试的：撤回与「还没对账到」在客户端看来一样', () => {
    const channel = usePublicRealtimeChannel('tok-public')
    latest().emit('close', { code: REALTIME_PUBLIC_GRANT_CLOSE_CODE })
    expect(channel.isRejected.value).toBe(true)
    vi.advanceTimersByTime(1000)
    // 停下不再连的话，刚发布出去的链接会在那几秒的对账窗口里被判成永久失败
    expect(FakeSocket.instances).toHaveLength(2)
  })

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

  it('⚠ 1008 才是「别再连了」', () => {
    const channel = usePublicRealtimeChannel('tok-public')
    latest().emit('close', { code: 1008 })
    vi.advanceTimersByTime(60_000)
    expect(channel.isRejected.value).toBe(true)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('重新连上就把「被拒」这件事收回去', () => {
    const channel = usePublicRealtimeChannel('tok-public')
    latest().emit('close', { code: REALTIME_PUBLIC_GRANT_CLOSE_CODE })
    vi.advanceTimersByTime(1000)
    latest().emit('open')
    expect(channel.isRejected.value).toBe(false)
  })

  it('⚠ 关闭时票据也要清掉，否则回到登录态还在报公开子协议', () => {
    usePublicRealtimeChannel('tok-public')
    closeRealtimeChannel()
    localStorage.setItem(STORAGE_KEYS.accessToken, 'tok-1')

    useRealtimeChannel()

    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-1'])
  })
})

describe('画布初值', () => {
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

  it('连接未就绪或无人订阅时不发补发请求', () => {
    const channel = useRealtimeChannel()
    channel.requestSnapshot('dashboard:unknown')
    channel.subscribe('dashboard:d1', () => undefined)
    latest().sent = []
    latest().readyState = 0
    channel.requestSnapshot('dashboard:d1')
    expect(latest().sent).toEqual([])
  })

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

describe('连接态', () => {
  it('还没有凭据时是 closed，不是 connecting', () => {
    // 没票据压根不去连，说 connecting 等于报一条不存在的握手
    localStorage.removeItem(STORAGE_KEYS.accessToken)
    const channel = useRealtimeChannel()
    expect(channel.connectionState.value).toBe('closed')
  })

  it('握手中是 connecting，连上是 open', () => {
    const channel = useRealtimeChannel()
    expect(channel.connectionState.value).toBe('connecting')
    latest().emit('open')
    expect(channel.connectionState.value).toBe('open')
  })

  it('⚠ 断了立刻是 reconnecting，不等退避到点', () => {
    // 等到点才说的话，退避涨到半分钟时屏上会有半分钟在拿旧值冒充实时
    const channel = useRealtimeChannel()
    latest().emit('open')
    latest().emit('close', { code: 1006 })
    expect(channel.connectionState.value).toBe('reconnecting')
  })

  it('⚠ 重连期间不退回 connecting：那是「还没连上过」的说法', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1000)
    expect(channel.connectionState.value).toBe('reconnecting')
  })

  it('重连上了回到 open', () => {
    const channel = useRealtimeChannel()
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1000)
    latest().emit('open')
    expect(channel.connectionState.value).toBe('open')
  })

  it('⚠ 握手被拒（1008）是 error：不再重连，也不许停在 open', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    latest().emit('close', { code: 1008 })
    expect(channel.connectionState.value).toBe('error')
  })

  it('主动关掉是 closed', () => {
    const channel = useRealtimeChannel()
    latest().emit('open')
    closeRealtimeChannel()
    expect(channel.connectionState.value).toBe('closed')
  })

  it('⚠ isConnected 是从连接态派生的，只有 open 算连上', () => {
    // 两份各判各的话，「屏上标没标数据可能过期」与「通道到底通不通」会各说各的
    const channel = useRealtimeChannel()
    expect(channel.isConnected.value).toBe(false)
    latest().emit('open')
    expect(channel.isConnected.value).toBe(true)
    latest().emit('close', { code: 1006 })
    expect(channel.isConnected.value).toBe(false)
  })

  it('换一枚公开票据重连时先回到 closed，再重新握手', () => {
    usePublicRealtimeChannel('tok-a')
    latest().emit('open')
    const channel = usePublicRealtimeChannel('tok-b')
    expect(channel.connectionState.value).toBe('connecting')
  })
})

describe('令牌续期、序号保护与空票据可靠性', () => {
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

    // 节流窗口内再次出现缺口不重复触发快照请求
    latest().sent = []
    latest().emit('message', { data: dataFrame('dashboard:d1', { v: 3 }, 12) })
    expect(sentTopics(latest(), 'subscribe')).toEqual([])
  })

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

  it('空字符串或空白公开票据规范化为 null 且不发起空子协议握手', () => {
    expect(setPublicTicket('')).toBe(false)
    expect(hasPublicTicket()).toBe(false)
    expect(setPublicTicket('   ')).toBe(false)
    expect(hasPublicTicket()).toBe(false)

    // 即使存在登录态 token，空公开票据也不回落到 dt.auth 握手
    const emptyChannel = usePublicRealtimeChannel('')
    expect(emptyChannel.connectionState.value).toBe('closed')
    expect(FakeSocket.instances).toHaveLength(0)

    // 从有效公开票据切回空白时关闭旧连接且不再重连
    usePublicRealtimeChannel('tok-pub')
    const opened = latest()
    expect(opened.protocols).toEqual([PUBLIC_SUBPROTOCOL, 'tok-pub'])
    usePublicRealtimeChannel('   ')
    expect(opened.closed).toBe(true)
    expect(FakeSocket.instances).toHaveLength(1)
  })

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

    // 等待刷新重试期间再次调用 useRealtimeChannel 不会拿过期票建连
    useRealtimeChannel()
    expect(FakeSocket.instances).toHaveLength(1)

    // 退避后刷新成功并按 1 秒重连建立新连接
    await vi.advanceTimersByTimeAsync(1_000)
    expect(refreshApi).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, 'tok-recovered'])
  })

  it('4001 刷新在途期间主动关闭通道后，不再建立新连接', async () => {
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

  it('1006/1012/1013 重连时 JWT 已过期会先刷新令牌再握手，绝不携过期票拨号', async () => {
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

    // 断线期间 JWT 过期，服务端以 1006/1012/1013 关闭
    vi.setSystemTime(Date.now() + 180_000)
    latest().emit('close', { code: 1006 })
    vi.advanceTimersByTime(1_000)
    // 不应携过期票建立第二次连接，必须先触发 refresh
    expect(FakeSocket.instances).toHaveLength(1)
    expect(channel.connectionState.value).toBe('reconnecting')
    await flushPromises()
    expect(refresh).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1_000)
    expect(FakeSocket.instances).toHaveLength(2)
    expect(latest().protocols).toEqual([AUTH_SUBPROTOCOL, freshJwt])
  })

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

      // 相同被拒令牌不触发重连
      auth.accessToken = 'tok-1'
      await nextTick()
      expect(FakeSocket.instances).toHaveLength(1)

      // 新令牌到达后自动恢复并重订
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

      // 已打开的连接在令牌轮换时不主动断开
      auth.accessToken = 'tok-rotated-while-open'
      await nextTick()
      expect(FakeSocket.instances).toHaveLength(2)
      expect(latest().closed).toBe(false)
    } finally {
      scope.stop()
    }
  })

  it('BUG-030: 服务端 accept 后立即以 1013/4029/4003 关闭时保留指数退避，不归零空转', () => {
    useRealtimeChannel()
    // 第一次：open 后未收到业务帧即被 1013 关闭，退避进入 1s -> 2s
    latest().emit('open')
    latest().emit('close', { code: 1013 })
    vi.advanceTimersByTime(999)
    expect(FakeSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(2)

    // 第二次：再次 open 后无帧被 4029 关闭，退避保持翻倍到 2s，不能被 open 重置回 1s
    latest().emit('open')
    latest().emit('close', { code: 4029 })
    vi.advanceTimersByTime(1999)
    expect(FakeSocket.instances).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(3)

    // 第三次：收到业务帧后真正复位退避，之后断线重新从 1s 开始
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
