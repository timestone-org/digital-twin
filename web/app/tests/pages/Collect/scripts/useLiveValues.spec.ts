/** @fileoverview 数据源分片帧的完整合并、逐点心跳与换源隔离契约。 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, watchEffect } from 'vue'

import {
  useLiveValues,
  type LiveValues,
} from '@/pages/Collect/scripts/useLiveValues'
import { STREAM_TIMEOUT_MS } from '@/pages/Collect/scripts/useSampleFreshness'

/** 模拟实时频道订阅记录。 */
interface Subscription {
  topic: string
  handler: (payload: unknown) => void
  unsubscribe: () => void
}

const subscriptions: Subscription[] = []
const isConnected = ref(true)

vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({
    isConnected,
    subscribe: (topic: string, handler: (payload: unknown) => void) => {
      const unsubscribe = vi.fn()
      subscriptions.push({ topic, handler, unsubscribe })
      return unsubscribe
    },
  }),
}))

/** 挂载使用实时值的测试组件并返回其状态与控制句柄。 */
function mountLive() {
  const sourceId = ref('s1')
  let state: LiveValues | undefined
  const wrapper = mount(
    defineComponent({
      /** 初始化当前数据源的实时值状态。 */
      setup() {
        state = useLiveValues(sourceId)
        return () => h('div')
      },
    }),
  )
  if (state === undefined) throw new Error('实时值未初始化')
  return { sourceId, state, wrapper }
}

/**
 * 构造单条模拟点位实时读数。
 * @param number 点位序号
 * @param sourceId 所属数据源标识
 * @param value 点位读数
 */
function pointItem(number: number, sourceId = 's1', value = number) {
  return {
    nodeKey: `${sourceId}:PT${String(number).padStart(4, '0')}`,
    state: 'ok',
    value,
    timestampMs: 1,
    quality: 'good',
  }
}

/** 构造包含 1119 个点位的整源模拟读数列表。 */
function sourceItems() {
  return Array.from({ length: 1119 }, (_, index) => pointItem(index + 1))
}

/**
 * 向指定主题的订阅者推送模拟实时消息。
 * @param items 推送的读数条目列表
 * @param topic 目标订阅主题
 */
function emit(items: readonly unknown[], topic = 'collect:s1'): void {
  const subscription = subscriptions.find((one) => one.topic === topic)
  if (subscription === undefined) throw new Error(`尚未订阅 ${topic}`)
  subscription.handler({ items })
}

/** 分多片推送整源全部模拟点位读数。 */
function emitFullSource(): void {
  const items = sourceItems()
  for (let start = 0; start < items.length; start += 500) {
    emit(items.slice(start, start + 500))
  }
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2026, 9, 9, 2))
  subscriptions.length = 0
  isConnected.value = true
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** 验证整源分片实时值的合并、心跳保鲜、断线陈旧与换源隔离行为。 */
describe('整源分片实时值', () => {
  /** 验证多片初帧合并为完整的点位读数集合。 */
  it('1119 个点位的多片初帧合并为完整清单', () => {
    const { state } = mountLive()
    emitFullSource()

    expect(state.samples.value.size).toBe(1119)
    expect(state.samples.value.get('s1:PT0001')).toEqual({
      state: 'ok',
      value: 1,
      timestampMs: 1,
      quality: 'good',
    })
    expect(state.samples.value.get('s1:PT1000')).toMatchObject({ value: 1000 })
    expect(state.samples.value.get('s1:PT1001')).toMatchObject({ value: 1001 })
    expect(state.samples.value.get('s1:PT1119')).toMatchObject({ value: 1119 })
    expect(state.staleKeys.value.size).toBe(0)
  })

  /** 验证增量更新指定点位时保留其余点位读数。 */
  it('第 1001 与 1119 个点位的增量更新保留其余点位', async () => {
    const { state } = mountLive()
    emitFullSource()
    const initialMap = state.samples.value
    let untouchedRuns = 0
    let updatedRuns = 0
    const stopUntouched = watchEffect(() => {
      void state.samples.value.get('s1:PT0001')
      untouchedRuns += 1
    })
    const stopUpdated = watchEffect(() => {
      void state.samples.value.get('s1:PT1001')
      updatedRuns += 1
    })
    emit([pointItem(1001, 's1', 40.1), pointItem(1119, 's1', 51.9)])
    await nextTick()
    stopUntouched()
    stopUpdated()

    expect(state.samples.value).toBe(initialMap)
    expect(untouchedRuns).toBe(1)
    expect(updatedRuns).toBe(2)
    expect(state.samples.value.size).toBe(1119)
    expect(state.samples.value.get('s1:PT1001')).toMatchObject({ value: 40.1 })
    expect(state.samples.value.get('s1:PT1119')).toMatchObject({ value: 51.9 })
    expect(state.samples.value.get('s1:PT0001')).toMatchObject({ value: 1 })
  })

  /** 验证 60 秒全源心跳含窗口抖动时未变化读数保持有效，静默超限后标为陈旧。 */
  it('60 秒全源心跳使所有未变化读数保持有效并在长期静默后标旧', async () => {
    const { state } = mountLive()
    emitFullSource()
    for (let heartbeat = 0; heartbeat < 4; heartbeat += 1) {
      await vi.advanceTimersByTimeAsync(62_000)
      expect(state.staleKeys.value.size).toBe(0)
      emitFullSource()
      expect(state.staleKeys.value.size).toBe(0)
    }

    expect(state.samples.value.get('s1:PT1119')).toMatchObject({
      timestampMs: 1,
    })
    await vi.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS)
    expect(state.staleKeys.value.size).toBe(1119)
  })

  /** 验证局部点位心跳不会将其余未上报点位视为最新。 */
  it('前 1000 个点位的心跳不能把其余点位冒充为最新', async () => {
    const { state } = mountLive()
    emitFullSource()
    const firstThousand = sourceItems().slice(0, 1000)
    for (let heartbeat = 0; heartbeat < 3; heartbeat += 1) {
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state.staleKeys.value.has('s1:PT1000')).toBe(false)
      emit(firstThousand)
    }

    expect(state.staleKeys.value.size).toBe(119)
    expect(state.staleKeys.value.has('s1:PT1000')).toBe(false)
    expect(state.staleKeys.value.has('s1:PT1001')).toBe(true)
    expect(state.staleKeys.value.has('s1:PT1119')).toBe(true)
  })

  /** 验证断线后保留最后值并标记陈旧，重连后按上报逐片恢复。 */
  it('断线保留最后值并标陈旧，重连后逐片恢复有效性', async () => {
    const { state } = mountLive()
    emitFullSource()
    isConnected.value = false
    await nextTick()

    expect(state.samples.value.get('s1:PT1119')).toMatchObject({ value: 1119 })
    expect(state.staleKeys.value.size).toBe(1119)
    isConnected.value = true
    await nextTick()
    expect(state.staleKeys.value.size).toBe(1119)
    emit([pointItem(1119, 's1', 25.5)])
    expect(state.staleKeys.value.has('s1:PT1119')).toBe(false)
    expect(state.staleKeys.value.size).toBe(1118)
  })

  /** 验证切换数据源后清空旧状态并丢弃迟到或串源的消息。 */
  it('换源清空旧值并丢弃迟到的旧源帧与混入的新源帧', async () => {
    const { sourceId, state } = mountLive()
    const previous = subscriptions[0]
    if (previous === undefined) throw new Error('原数据源未订阅')
    emitFullSource()
    sourceId.value = 's2'
    await nextTick()

    expect(previous.unsubscribe).toHaveBeenCalledOnce()
    expect(state.samples.value.size).toBe(0)
    expect(state.staleKeys.value.size).toBe(0)
    previous.handler({ items: [pointItem(1119, 's2', 99)] })
    emit([pointItem(1119), pointItem(1119, 's2', 23.5)], 'collect:s2')

    expect(state.samples.value.size).toBe(1)
    expect(state.samples.value.has('s1:PT1119')).toBe(false)
    expect(state.samples.value.get('s2:PT1119')).toMatchObject({ value: 23.5 })
  })
})

/** 验证有效零值在质量变坏或报错后仍可核对，切换数据源后清除。 */
it('有效的零值可在质量变坏或读数报错后核对，换源后作废', async () => {
  const { state, sourceId } = mountLive()
  const item = pointItem(1, 's1', 0)
  emit([{ ...item, state: 'stale' }])
  expect(state.lastGood.has(item.nodeKey)).toBe(false)
  emit([item])
  emit([{ ...item, quality: 'bad', value: 9, timestampMs: 2 }])
  emit([{ nodeKey: item.nodeKey, state: 'error', errorMessage: '读取失败' }])
  expect(state.lastGood.get(item.nodeKey)).toMatchObject({
    quality: 'good',
    value: 0,
    timestampMs: 1,
  })
  expect(state.samples.value.get(item.nodeKey)?.state).toBe('error')
  sourceId.value = 's2'
  await nextTick()
  expect(state.lastGood.size).toBe(0)
})
