/**
 * @fileoverview 验证绑定读取器与模块状态汇总对实时、常量、派生与序列来源的处理契约。
 */
import { describe, expect, it } from 'vitest'
import type { BindingPayload, BindingSpec, PointSample } from '@dt/contracts'
import { computeModuleStatus, computeModuleValues } from '@dt/runtime'

import { createBindingReader } from '@/runtime/bindingReader'
import { decodePointItem } from '@/runtime/pointFrames'

/**
 * 构造用于测试的绑定配置对象。
 * @param over 需要覆盖的字段
 */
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

const SPEC: BindingSpec = { key: 'value', label: '数值', dataType: 'number' } // 测试用字段绑定规格

/**
 * 基于给定快照表创建绑定读取器。
 * @param samples 点位键到采样值的映射
 */
function readerOf(samples: Record<string, PointSample>) {
  return createBindingReader((key) => samples[key])
}

/**
 * 计算给定绑定与采样快照对应的模块状态。
 * @param bindings 模块绑定列表
 * @param samples 点位键到采样值的映射
 */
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

/** 验证实时点位绑定的读取结果。 */
describe('实时点位', () => {
  /** 验证尚未收到快照时返回等待态。 */
  it('还没收到过快照时是等首帧', () => {
    const slot = readerOf({})(
      binding({ sourceKind: 'opcua', nodeKey: 's:1' }),
      {},
    )

    expect(slot).toEqual({ state: 'pending' })
  })

  /** 验证正常采样返回对应数值与时间戳。 */
  it('ok 档给值与采样时刻', () => {
    const slot = readerOf({
      's:1': { state: 'ok', value: 7, timestampMs: 99, quality: 'good' },
    })(binding({ sourceKind: 'opcua', nodeKey: 's:1' }), {})

    expect(slot).toEqual({ state: 'ok', value: 7, timestampMs: 99 })
  })

  /** 验证较早时间戳的正常读数保留原始采样时刻。 */
  it('时刻很旧的读数照给值，时刻原样带出不换成墙钟', () => {
    const slot = readerOf({
      's:1': { state: 'ok', value: 7, timestampMs: 42, quality: 'good' },
    })(binding({ sourceKind: 'opcua', nodeKey: 's:1' }), {})

    expect(slot).toEqual({ state: 'ok', value: 7, timestampMs: 42 })
  })

  /** 验证错误采样透传错误信息。 */
  it('error 档给原因，不拿 null 冒充读数', () => {
    const slot = readerOf({
      's:1': { state: 'error', errorMessage: '点位快照暂时读不到' },
    })(binding({ sourceKind: 'opcua', nodeKey: 's:1' }), {})

    expect(slot).toEqual({
      state: 'error',
      message: '点位快照暂时读不到',
    })
  })

  /** 验证未选择点位的实时绑定返回错误提示。 */
  it('还没挑点位时说清楚，而不是永远等首帧', () => {
    const slot = readerOf({})(binding({ sourceKind: 'opcua' }), {})

    expect(slot).toEqual({ state: 'error', message: '实时绑定尚未选择点位' })
  })
})

/** 验证常量与派生绑定的求值及状态传播。 */
describe('常量与派生', () => {
  /** 验证数值零与布尔假作为合法常量返回。 */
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

  /** 验证未配置常量值时返回错误态。 */
  it('常量没配过时说得出为什么', () => {
    const slot = readerOf({})(binding({ staticValueJson: null }), {})

    expect(slot).toMatchObject({ state: 'error' })
  })

  /** 验证派生绑定按同节点其他槽值计算结果。 */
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

  /** 验证派生绑定缺少运算规格时返回错误提示。 */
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

  /** 验证上游槽状态沿派生槽透传错误、等待和陈旧标记。 */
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

  /** 验证整块求值时上游点位异常或等待沿派生链传播。 */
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

/** 验证异步序列类绑定在同步读取器中的提示行为。 */
describe('序列类来源', () => {
  /** 验证点位历史绑定返回异步取数错误提示。 */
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

  /** 验证数据台账绑定返回与点位历史一致的错误提示。 */
  it('数据台账：同样给不出，且与点位历史同一句话', () => {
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

/** 验证绑定采样结果向模块状态的映射。 */
describe('通到模块状态', () => {
  const realtime = [binding({ sourceKind: 'opcua', nodeKey: 's:1' })]

  /** 验证陈旧采样使模块状态显示为陈旧。 */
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

  /** 验证非正常质量位使模块状态显示为错误或陈旧。 */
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

  /** 验证时间戳较早的正常采样仍使模块处于已连接状态。 */
  it('很久没变的快照照样让模块显示成 connected', () => {
    expect(
      statusOf(realtime, {
        's:1': { state: 'ok', value: 1, timestampMs: 1, quality: 'good' },
      }),
    ).toBe('connected')
  })

  /** 验证错误采样使模块处于错误状态。 */
  it('取不到的快照让模块显示成 error', () => {
    expect(
      statusOf(realtime, {
        's:1': { state: 'error', errorMessage: '读不到' },
      }),
    ).toBe('error')
  })

  /** 验证正常采样使模块处于已连接状态。 */
  it('正常的快照让模块显示成 connected', () => {
    expect(
      statusOf(realtime, {
        's:1': { state: 'ok', value: 1, timestampMs: 1, quality: 'good' },
      }),
    ).toBe('connected')
  })

  /** 验证尚未收到任何帧时模块处于加载状态。 */
  it('一帧都还没来时是 loading', () => {
    expect(statusOf(realtime, {})).toBe('loading')
  })
})
