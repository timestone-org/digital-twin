/**
 * @fileoverview 契约：一条绑定读成运行时的槽结果，而 `PointSample` 的三档
 * 真的能让 `@dt/runtime` 的 `computeModuleStatus` 给出 stale / error——
 * 这正是 DASHBOARD_DESIGN §4.3 依赖的那条信息通路。
 */
import { describe, expect, it } from 'vitest'
import type { BindingPayload, BindingSpec, PointSample } from '@dt/contracts'
import { computeModuleStatus, computeModuleValues } from '@dt/runtime'

import { createBindingReader } from '@/runtime/bindingReader'
import { decodePointItem } from '@/runtime/pointFrames'

function binding(over: Partial<BindingPayload> = {}): BindingPayload {
  return {
    id: 'b1',
    nodeId: 'n1',
    fieldKey: 'value',
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '',
    updatedAt: '',
    ...over,
  }
}

const SPEC: BindingSpec = { key: 'value', label: '数值', dataType: 'number' }

/** 用一份快照表造读取器。 */
function readerOf(samples: Record<string, PointSample>) {
  return createBindingReader((key) => samples[key])
}

/** 走一遍求值 + 状态机，验证一条绑定最终会让模块显示成什么。 */
function statusOf(
  bindings: readonly BindingPayload[],
  samples: Record<string, PointSample>,
): string {
  const evaluated = computeModuleValues({
    specs: [SPEC],
    bindings,
    read: readerOf(samples),
  })
  return computeModuleStatus({
    unboundRequiredCount: 0,
    tally: evaluated.tally,
    hasStaleData: Object.values(evaluated.slots).some(
      (slot) => slot.isStale === true,
    ),
  })
}

describe('实时点位', () => {
  it('还没收到过快照时是等首帧', () => {
    const slot = readerOf({})(
      binding({ sourceKind: 'opcua', nodeKey: 's:1' }),
      {},
    )

    expect(slot).toEqual({ state: 'pending' })
  })

  it('ok 档给值与采样时刻', () => {
    const slot = readerOf({
      's:1': { state: 'ok', value: 7, timestampMs: 99, quality: 'good' },
    })(binding({ sourceKind: 'opcua', nodeKey: 's:1' }), {})

    expect(slot).toEqual({ state: 'ok', value: 7, timestampMs: 99 })
  })

  it('时刻很旧的读数照给值，时刻原样带出不换成墙钟', () => {
    const slot = readerOf({
      's:1': { state: 'ok', value: 7, timestampMs: 42, quality: 'good' },
    })(binding({ sourceKind: 'opcua', nodeKey: 's:1' }), {})

    expect(slot).toEqual({ state: 'ok', value: 7, timestampMs: 42 })
  })

  it('error 档给原因，不拿 null 冒充读数', () => {
    const slot = readerOf({
      's:1': { state: 'error', errorMessage: '点位快照暂时读不到' },
    })(binding({ sourceKind: 'opcua', nodeKey: 's:1' }), {})

    expect(slot).toEqual({
      state: 'error',
      message: '点位快照暂时读不到',
    })
  })

  it('还没挑点位时说清楚，而不是永远等首帧', () => {
    const slot = readerOf({})(binding({ sourceKind: 'opcua' }), {})

    expect(slot).toEqual({ state: 'error', message: '实时绑定尚未选择点位' })
  })
})

describe('常量与派生', () => {
  it('常量的零与假都是合法取值', () => {
    expect(readerOf({})(binding({ staticValueJson: 0 }), {})).toEqual({
      state: 'ok',
      value: 0,
    })
    expect(readerOf({})(binding({ staticValueJson: false }), {})).toEqual({
      state: 'ok',
      value: false,
    })
  })

  it('常量没配过时说得出为什么', () => {
    const slot = readerOf({})(binding({ staticValueJson: null }), {})

    expect(slot).toMatchObject({ state: 'error' })
  })

  it('派生按同节点的其它槽算', () => {
    const slot = readerOf({})(
      binding({
        fieldKey: 'total',
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: ['a', 'b'] },
      }),
      { a: 2, b: 3 },
    )

    expect(slot).toEqual({ state: 'ok', value: 5 })
  })

  it('派生没配运算规格时说得出为什么', () => {
    const slot = readerOf({})(
      binding({ sourceKind: 'computed', computeJson: null }),
      {},
    )

    expect(slot).toEqual({
      state: 'error',
      message: '派生绑定没有配置运算规格',
    })
  })

  it('上游输入槽报错或等首帧时，派生槽透传 error/pending 而不伪装成 ok', () => {
    const computedBinding = binding({
      fieldKey: 'total',
      sourceKind: 'computed',
      computeJson: { op: 'sum', inputs: ['a', 'b'] },
    })

    expect(
      readerOf({})(
        computedBinding,
        { b: 3 },
        {
          a: { state: 'error', message: '点位读数质量不可用' },
          b: { state: 'ok' },
        },
      ),
    ).toEqual({ state: 'error', message: '点位读数质量不可用' })

    expect(
      readerOf({})(
        computedBinding,
        { b: 3 },
        { a: { state: 'pending' }, b: { state: 'ok' } },
      ),
    ).toEqual({ state: 'pending' })

    expect(
      readerOf({})(
        computedBinding,
        { a: 2, b: 3 },
        { a: { state: 'ok', isStale: true }, b: { state: 'ok' } },
      ),
    ).toEqual({ state: 'ok', value: 5, isStale: true })
  })

  it('整块求值时上游点位断连或等首帧沿派生链向上传播状态', () => {
    const bindings = [
      binding({ id: 'b1', fieldKey: 'a', sourceKind: 'opcua', nodeKey: 's:1' }),
      binding({
        id: 'b2',
        fieldKey: 'b',
        sourceKind: 'static',
        staticValueJson: 10,
      }),
      binding({
        id: 'b3',
        fieldKey: 'mid',
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: ['a', 'b'] },
      }),
      binding({
        id: 'b4',
        fieldKey: 'total',
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: ['mid', 'b'] },
      }),
    ]

    const errored = computeModuleValues({
      specs: [],
      bindings,
      read: readerOf({
        's:1': { state: 'error', errorMessage: '点位断开' },
      }),
    })
    expect(errored.slots.mid).toEqual({ state: 'error', message: '点位断开' })
    expect(errored.slots.total).toEqual({ state: 'error', message: '点位断开' })
    expect(errored.values).toEqual({ b: 10 })
    expect(errored.errors).toEqual({
      a: '点位断开',
      mid: '点位断开',
      total: '点位断开',
    })
    expect(errored.tally.error).toBe(3)
    expect(errored.tally.empty).toBe(0)

    const waiting = computeModuleValues({
      specs: [],
      bindings,
      read: readerOf({}),
    })
    expect(waiting.slots.mid).toEqual({ state: 'pending' })
    expect(waiting.slots.total).toEqual({ state: 'pending' })
    expect(waiting.values).toEqual({ b: 10 })
    expect(waiting.tally.pending).toBe(3)
    expect(waiting.tally.empty).toBe(0)
  })
})

describe('序列类来源', () => {
  it('点位历史：同步读取器给不出，说清楚而不是留白', () => {
    const slot = readerOf({})(
      binding({
        sourceKind: 'archive',
        detailJson: { nodeKey: 's:1', range: { lastWindow: '1h' } },
      }),
      {},
    )

    expect(slot).toEqual({
      state: 'error',
      message: '序列要异步取数，画布上不展开',
    })
  })

  it('数据台账：同样给不出，且与点位历史同一句话', () => {
    // ⚠ 两者在这一层是同一件事（都要异步取数），措辞分家只会让人以为
    // 台账那条是另一种毛病
    const slot = readerOf({})(
      binding({
        sourceKind: 'dataset',
        detailJson: {
          datasetKey: 'ds:energy_log:进水量',
          range: { lastWindow: '1h' },
        },
      }),
      {},
    )

    expect(slot).toEqual({
      state: 'error',
      message: '序列要异步取数，画布上不展开',
    })
  })
})

describe('通到模块状态', () => {
  const realtime = [binding({ sourceKind: 'opcua', nodeKey: 's:1' })]

  it('WebSocket 标为陈旧的读数会让大屏模块显示陈旧', () => {
    const decoded = decodePointItem({
      nodeKey: 's:1',
      state: 'stale',
      value: 5,
      timestampMs: 99,
      quality: 'good',
    })
    expect(decoded).not.toBeNull()
    if (decoded === null) return

    expect(statusOf(realtime, { 's:1': decoded.sample })).toBe('stale')
  })

  it.each([
    ['bad', 'error'],
    ['uncertain', 'stale'],
  ] as const)('质量为 %s 的读数不显示成正常', (quality, status) => {
    expect(
      statusOf(realtime, {
        's:1': { state: 'ok', value: 5, timestampMs: 99, quality },
      }),
    ).toBe(status)
  })

  it('很久没变的快照照样让模块显示成 connected', () => {
    expect(
      statusOf(realtime, {
        's:1': { state: 'ok', value: 1, timestampMs: 1, quality: 'good' },
      }),
    ).toBe('connected')
  })

  it('取不到的快照让模块显示成 error', () => {
    expect(
      statusOf(realtime, {
        's:1': { state: 'error', errorMessage: '读不到' },
      }),
    ).toBe('error')
  })

  it('正常的快照让模块显示成 connected', () => {
    expect(
      statusOf(realtime, {
        's:1': { state: 'ok', value: 1, timestampMs: 1, quality: 'good' },
      }),
    ).toBe('connected')
  })

  it('一帧都还没来时是 loading', () => {
    expect(statusOf(realtime, {})).toBe('loading')
  })
})
