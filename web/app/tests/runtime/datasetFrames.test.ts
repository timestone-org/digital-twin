/** @fileoverview 台账实时推送帧解码、主题构造与通道订阅适配器的单元测试。 */
import { describe, expect, it, vi } from 'vitest'

import {
  datasetTopic,
  decodeDatasetChange,
  decodeDatasetChanges,
  decodeDatasetItem,
  decodeDatasetItems,
} from '@/runtime/datasetFrames'
import {
  createDatasetChangeSubscribe,
  createDatasetSubscribe,
  type DatasetValueListener,
} from '@/runtime/datasetStream'
import type { TopicHandler } from '@/runtime/topicRegistry'

/** 验证台账标量与变更事件帧的解码规则。 */
describe('datasetFrames', () => {
  /** 验证正常标量条目保留零值、假值、时间戳与陈旧截止时刻。 */
  it('解码正常台账标量条目并保留零值与假值', () => {
    const items = decodeDatasetItems({
      items: [
        {
          kind: 'dataset',
          datasetKey: 'ds:energy:kwh',
          tableCode: 'energy',
          state: 'ok',
          value: 0,
          timestampMs: 1_761_188_400_000,
          staleAtMs: 1_761_189_060_000,
        },
        {
          kind: 'dataset',
          datasetKey: 'ds:energy:running',
          tableCode: 'energy',
          state: 'ok',
          value: false,
          timestampMs: 1_761_188_400_000,
          staleAtMs: null,
        },
      ],
    })
    expect(items).toEqual([
      {
        datasetKey: 'ds:energy:kwh',
        tableCode: 'energy',
        value: {
          slot: {
            state: 'ok',
            value: 0,
            timestampMs: 1_761_188_400_000,
            dependsOnRealtime: false,
          },
          staleAtMs: 1_761_189_060_000,
        },
      },
      {
        datasetKey: 'ds:energy:running',
        tableCode: 'energy',
        value: {
          slot: {
            state: 'ok',
            value: false,
            timestampMs: 1_761_188_400_000,
            dependsOnRealtime: false,
          },
        },
      },
    ])
  })

  /** 验证空表条目与错误条目按约定的槽位形状解码。 */
  it('解码空表条目和错误条目，并忽略无关点位与非法条目', () => {
    const items = decodeDatasetItems({
      items: [
        { nodeKey: 'src:p1', state: 'ok', value: 12, timestampMs: 100 },
        { kind: 'dataset_changed', tableCode: 'energy', ts: null },
        {
          kind: 'dataset',
          datasetKey: 'ds:empty:col',
          tableCode: 'empty',
          state: 'ok',
          value: null,
          timestampMs: null,
          staleAtMs: null,
        },
        {
          kind: 'dataset',
          datasetKey: 'ds:bad:col',
          tableCode: 'bad',
          state: 'error',
          errorMessage: ' ',
        },
        {
          kind: 'dataset',
          datasetKey: 'ds:nan:col',
          tableCode: 'nan',
          state: 'ok',
          value: 1,
          timestampMs: Number.NaN,
        },
      ],
    })
    expect(items).toEqual([
      {
        datasetKey: 'ds:empty:col',
        tableCode: 'empty',
        value: { slot: { state: 'ok', value: null } },
      },
      {
        datasetKey: 'ds:bad:col',
        tableCode: 'bad',
        value: { slot: { state: 'error', message: '台账绑定暂不可用' } },
      },
    ])
    expect(decodeDatasetItem(null)).toBeNull()
  })

  /** 验证变更事件解码并忽略非变更条目与非法载荷。 */
  it('解码台账变更事件条目并生成台账订阅主题', () => {
    const events = decodeDatasetChanges({
      items: [
        { kind: 'dataset', datasetKey: 'ds:a:b', tableCode: 'a', state: 'ok' },
        {
          kind: 'dataset_changed',
          tableCode: 'energy',
          tableId: 't-1',
          ts: '2026-10-23T03:00:00Z',
        },
        { kind: 'dataset_changed', tableCode: 'water', ts: null },
        { kind: 'dataset_changed', tableCode: '' },
      ],
    })
    expect(events).toEqual([
      {
        tableCode: 'energy',
        tableId: 't-1',
        ts: '2026-10-23T03:00:00Z',
      },
      { tableCode: 'water', ts: null },
    ])
    expect(decodeDatasetChange('bad')).toBeNull()
    expect(datasetTopic('table-1')).toBe('dataset:table-1')
  })
})

/** 验证台账标量与变更事件订阅适配器的过滤与退订行为。 */
describe('datasetStream', () => {
  /** 验证台账标量订阅仅转发目标列更新且支持缺失通道降级。 */
  it('按绑定键过滤台账标量推送，无主题或无订阅方法时安全空退订', () => {
    const handlers = new Map<string, TopicHandler>()
    const unsubscribeSpy = vi.fn()
    const subscribe = createDatasetSubscribe(
      {
        subscribe(topic, handler) {
          handlers.set(topic, handler)
          return unsubscribeSpy
        },
      },
      () => 'dashboard:d1',
    )
    const received = vi.fn<DatasetValueListener>()
    const stop = subscribe(['ds:energy:kwh'], received)
    handlers.get('dashboard:d1')?.({
      items: [
        {
          kind: 'dataset',
          datasetKey: 'ds:energy:kwh',
          tableCode: 'energy',
          state: 'ok',
          value: 42,
          timestampMs: 1_000,
          staleAtMs: null,
        },
        {
          kind: 'dataset',
          datasetKey: 'ds:other:val',
          tableCode: 'other',
          state: 'ok',
          value: 99,
          timestampMs: 1_000,
          staleAtMs: null,
        },
      ],
    })
    expect(received).toHaveBeenCalledTimes(1)
    expect(received.mock.calls[0]?.[0]).toHaveLength(1)
    expect(received.mock.calls[0]?.[0]?.[0]?.datasetKey).toBe('ds:energy:kwh')
    stop()
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1)

    const noop = createDatasetSubscribe({}, () => 'dashboard:d1')
    expect(() => noop(['ds:energy:kwh'], vi.fn())()).not.toThrow()
  })

  /** 验证变更事件订阅只转发合法的台账变更事件。 */
  it('变更事件订阅忽略纯点位帧并只转发 dataset_changed 事件', () => {
    const handlers = new Map<string, TopicHandler>()
    const subscribe = createDatasetChangeSubscribe(
      {
        subscribe(topic, handler) {
          handlers.set(topic, handler)
          return () => handlers.delete(topic)
        },
      },
      () => 'dashboard:d1',
    )
    const onEvents = vi.fn()
    const stop = subscribe(onEvents)
    handlers.get('dashboard:d1')?.({
      items: [{ nodeKey: 's:p', state: 'ok', value: 1, timestampMs: 1 }],
    })
    expect(onEvents).not.toHaveBeenCalled()
    handlers.get('dashboard:d1')?.({
      items: [{ kind: 'dataset_changed', tableCode: 'energy', ts: null }],
    })
    expect(onEvents).toHaveBeenCalledWith([{ tableCode: 'energy', ts: null }])
    stop()
    expect(handlers.size).toBe(0)
  })
})
