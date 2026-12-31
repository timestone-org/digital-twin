/** @fileoverview 节点初值读取、实时更新、重连补读与切换竞态行为测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import type { Ref } from 'vue'
import { mount } from '@vue/test-utils'
import type { OpcuaNodeValue } from '@dt/contracts'

import * as opcuaApi from '@/api/opcua'
import * as channel from '@/composables/useRealtimeChannel'
import { useNodeValue } from '@/pages/Tools/OpcuaServerDetail/scripts/useNodeValue'

/** 实时推送消息处理函数类型。 */
type Handler = (payload: Record<string, unknown>) => void

/**
 * 构造测试用节点值响应对象。
 * @param over 需要覆盖的节点值字段
 */
function value(over: Partial<OpcuaNodeValue> = {}): OpcuaNodeValue {
  return {
    node_id: 'ns=2;s=T1',
    identifier: 'T1',
    data_type: 'double',
    value: 1,
    is_live: true,
    ...over,
  }
}

/** 模拟实时通信通道并返回连接状态、推送与退订统计方法。 */
function fakeChannel(): {
  isConnected: Ref<boolean>
  push: (payload: Record<string, unknown>) => void
  unsubscribed: () => number
} {
  const state = { handler: null as Handler | null, offCount: 0 }
  const isConnected = ref(true)
  vi.spyOn(channel, 'useRealtimeChannel').mockReturnValue({
    isConnected,
    connectionState: ref('open'),
    isRejected: ref(false),
    rejectedCount: ref(0),
    requestSnapshot: vi.fn(),
    onError: () => () => undefined,
    subscribe: (_topic: string, handler: Handler) => {
      state.handler = handler
      return () => {
        state.offCount += 1
        state.handler = null
      }
    },
  })
  return {
    isConnected,
    push: (payload) => state.handler?.(payload),
    unsubscribed: () => state.offCount,
  }
}

/**
 * 挂载使用节点取值组合函数的测试宿主组件。
 * @param nodeId 当前选中的节点 ID 响应式引用
 * @param identifier 当前选中的节点标识响应式引用
 */
function harness(nodeId: Ref<string | null>, identifier: Ref<string | null>) {
  const source: { current: ReturnType<typeof useNodeValue> | null } = {
    current: null,
  }
  const wrapper = mount(
    defineComponent({
      /** 初始化测试宿主组件并绑定节点取值状态。 */
      setup() {
        source.current = useNodeValue(ref('i1'), nodeId, identifier)
        return () => null
      },
    }),
  )
  return { wrapper, source }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** 验证节点取值与实时订阅的交互行为。 */
describe('取值源', () => {
  /** 验证未选中节点时不发起读取或订阅。 */
  it('节点为 null 时不读也不订', async () => {
    fakeChannel()
    const read = vi.spyOn(opcuaApi, 'readNodeValue')
    const { wrapper } = harness(
      ref<string | null>(null),
      ref<string | null>(null),
    )
    await nextTick()
    expect(read).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  /** 验证选中节点仅读取一次初值且不持续轮询。 */
  it('选中节点后读一次初值——hub 只推变化，不会凭空给当前值', async () => {
    fakeChannel()
    const read = vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue(value())
    const { wrapper } = harness(ref<string | null>('n1'), ref('T1'))
    await nextTick()
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(read).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证收到匹配推送时直接更新当前值。 */
  it('推送到达时就地更新，不再发请求', async () => {
    const live = fakeChannel()
    const read = vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue(value())
    const { wrapper, source } = harness(ref<string | null>('n1'), ref('T1'))
    await vi.advanceTimersByTimeAsync(0)
    live.push({ items: [{ identifier: 'T1', value: 42 }] })
    await nextTick()
    expect(source.current?.value.value?.value).toBe(42)
    expect(read).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证断线标记陈旧并在重连后补读最新值。 */
  it('重连后补读断线期间错过的节点值', async () => {
    const live = fakeChannel()
    const read = vi
      .spyOn(opcuaApi, 'readNodeValue')
      .mockResolvedValueOnce(value({ value: 12 }))
      .mockResolvedValueOnce(value({ value: 28 }))
    const { wrapper, source } = harness(ref<string | null>('n1'), ref('T1'))
    await vi.advanceTimersByTimeAsync(0)
    live.isConnected.value = false
    await nextTick()
    expect(source.current?.value.value?.value).toBe(12)
    expect(source.current?.isStale.value).toBe(true)

    live.isConnected.value = true
    await vi.advanceTimersByTimeAsync(0)

    expect(read).toHaveBeenCalledTimes(2)
    expect(source.current?.value.value?.value).toBe(28)
    expect(source.current?.isStale.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证补读未完成时保留陈旧标记且迟到结果不覆盖新推送。 */
  it('补读完成之前保留陈旧状态，迟到的读数不覆盖更新的推送', async () => {
    const live = fakeChannel()
    const pending: { resolve?: (result: OpcuaNodeValue) => void } = {}
    vi.spyOn(opcuaApi, 'readNodeValue')
      .mockResolvedValueOnce(value({ value: 12 }))
      .mockImplementationOnce(
        () =>
          new Promise<OpcuaNodeValue>((resolve) => {
            pending.resolve = resolve
          }),
      )
    const { wrapper, source } = harness(ref<string | null>('n1'), ref('T1'))
    await vi.advanceTimersByTimeAsync(0)
    live.isConnected.value = false
    await nextTick()
    live.isConnected.value = true
    await nextTick()

    expect(source.current?.isStale.value).toBe(true)
    live.push({ items: [{ identifier: 'T1', value: 41 }] })
    pending.resolve?.(value({ value: 28 }))
    await vi.advanceTimersByTimeAsync(0)

    expect(source.current?.value.value?.value).toBe(41)
    expect(source.current?.isStale.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证取消选中节点时中止在途读取并退订通道。 */
  it('取消选择时中止尚未完成的读数，重连也不读旧节点', async () => {
    const live = fakeChannel()
    const read = vi
      .spyOn(opcuaApi, 'readNodeValue')
      .mockImplementation(() => new Promise<OpcuaNodeValue>(() => {}))
    const nodeId = ref<string | null>('n1')
    const identifier = ref<string | null>('T1')
    const { wrapper, source } = harness(nodeId, identifier)
    await nextTick()
    const signal = read.mock.calls[0]?.[2]

    nodeId.value = null
    await nextTick()
    live.isConnected.value = false
    await nextTick()
    live.isConnected.value = true
    await nextTick()

    expect(signal?.aborted).toBe(true)
    expect(live.unsubscribed()).toBe(1)
    expect(source.current?.loading.value).toBe(false)
    expect(read).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证无关节点的推送不影响当前节点显示值。 */
  it('⚠ 别的节点的推送不许抹掉当前值', async () => {
    const live = fakeChannel()
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue(value({ value: 7 }))
    const { wrapper, source } = harness(ref<string | null>('n1'), ref('T1'))
    await vi.advanceTimersByTimeAsync(0)
    live.push({ items: [{ identifier: 'OTHER', value: 999 }] })
    await nextTick()
    expect(source.current?.value.value?.value).toBe(7)
    wrapper.unmount()
  })

  /** 验证组件卸载时自动退订实时通道。 */
  it('⚠ 卸载后必须退订', async () => {
    const live = fakeChannel()
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue(value())
    const { wrapper } = harness(ref<string | null>('n1'), ref('T1'))
    await nextTick()
    wrapper.unmount()
    expect(live.unsubscribed()).toBeGreaterThan(0)
  })

  /** 验证切换节点时先清空上一节点的旧值。 */
  it('⚠ 换节点时先清空旧值，别让界面显示上一个节点的读数', async () => {
    fakeChannel()
    vi.spyOn(opcuaApi, 'readNodeValue')
      .mockResolvedValueOnce(value({ identifier: 'OLD' }))
      .mockImplementation(() => new Promise<OpcuaNodeValue>(() => {}))
    const nodeId = ref<string | null>('n1')
    const identifier = ref<string | null>('OLD')
    const { wrapper, source } = harness(nodeId, identifier)
    await vi.advanceTimersByTimeAsync(0)
    expect(source.current?.value.value?.identifier).toBe('OLD')
    nodeId.value = 'n2'
    identifier.value = 'NEW'
    await vi.advanceTimersByTimeAsync(0)
    expect(source.current?.value.value).toBeNull()
    wrapper.unmount()
  })

  /** 验证快速切换节点时较慢的响应不会覆盖新节点读数。 */
  it('⚠ 慢的那次不许覆盖快的那次', async () => {
    fakeChannel()
    const slow: { resolve: ((result: OpcuaNodeValue) => void) | null } = {
      resolve: null,
    }
    vi.spyOn(opcuaApi, 'readNodeValue')
      .mockImplementationOnce(
        () =>
          new Promise<OpcuaNodeValue>((resolve) => {
            slow.resolve = resolve
          }),
      )
      .mockResolvedValue(value({ identifier: 'FAST', value: 2 }))

    const nodeId = ref<string | null>('slow')
    const identifier = ref<string | null>('SLOW')
    const { wrapper, source } = harness(nodeId, identifier)
    await nextTick()
    nodeId.value = 'fast'
    identifier.value = 'FAST'
    await vi.advanceTimersByTimeAsync(0)
    expect(source.current?.value.value?.identifier).toBe('FAST')

    slow.resolve?.(value({ identifier: 'SLOW', value: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(source.current?.value.value?.identifier).toBe('FAST')
    wrapper.unmount()
  })

  /** 验证异常推送载荷不会覆盖当前已读到的值。 */
  it('⚠ 载荷形状不对时按「这批里没有它」处理，不抹掉当前值', async () => {
    const live = fakeChannel()
    vi.spyOn(opcuaApi, 'readNodeValue').mockResolvedValue(value({ value: 5 }))
    const { wrapper, source } = harness(ref<string | null>('n1'), ref('T1'))
    await vi.advanceTimersByTimeAsync(0)
    live.push({ items: 'not a list' })
    live.push({ items: [null, 'nope'] })
    await nextTick()
    expect(source.current?.value.value?.value).toBe(5)
    wrapper.unmount()
  })

  /** 验证初值未获取前推送消息不会构造残缺节点值。 */
  it('还没读到初值时，推送不凭空拼出一个值', async () => {
    const live = fakeChannel()
    vi.spyOn(opcuaApi, 'readNodeValue').mockRejectedValue(new Error('boom'))
    const { wrapper, source } = harness(ref<string | null>('n1'), ref('T1'))
    await vi.advanceTimersByTimeAsync(0)
    live.push({ items: [{ identifier: 'T1', value: 9 }] })
    await nextTick()
    expect(source.current?.value.value).toBeNull()
    wrapper.unmount()
  })

  /** 验证初值读取失败时暴露错误信息并清空旧值。 */
  it('取值失败时给出可读错误并清掉旧值', async () => {
    fakeChannel()
    vi.spyOn(opcuaApi, 'readNodeValue').mockRejectedValue(new Error('boom'))
    const { wrapper, source } = harness(ref<string | null>('n1'), ref('T1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(source.current?.error.value).toBeTruthy()
    expect(source.current?.value.value).toBeNull()
    wrapper.unmount()
  })
})
