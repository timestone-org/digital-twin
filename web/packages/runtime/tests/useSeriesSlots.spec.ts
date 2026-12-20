/**
 * @fileoverview 时序槽取数驱动器的批量请求、竞态防护、节拍刷新与错误处理测试。
 */
import type {
  BindingPayload,
  BindingSpec,
  SeriesOutcome,
  SeriesReader,
  SeriesRequest,
} from '@dt/contracts'
import { flushPromises } from '@vue/test-utils'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { describe, expect, it } from 'vitest'

import type { BindingSlot } from '../src/moduleValues'
import { fakeBinding } from '../src/testing/fixtures'
import { useSeriesSlots } from '../src/useSeriesSlots'

/** 按槽键索引的批量序列取数结果映射。 */
type Outcomes = ReadonlyMap<string, SeriesOutcome>

// 测试用时序数组槽声明列表
const SPECS: readonly BindingSpec[] = [
  {
    key: 'seriesValues',
    label: '系列',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [
      { key: 'series', label: '曲线', dataType: 'number', isTimeSeries: true },
    ],
  },
]

const SLOT_KEY = 'seriesValues[0].series' // 测试用时序子槽键

/**
 * 构造指定时间窗口的归档时序绑定。
 * @param lastWindow 查询时间窗口标识
 */
function seriesBinding(lastWindow: string): BindingPayload {
  return fakeBinding({
    id: `b-${lastWindow}`,
    fieldKey: SLOT_KEY,
    sourceKind: 'archive',
    detailJson: { nodeKey: 'src:p0', range: { lastWindow } },
  })
}

/**
 * 构造包含单个成功数据点的取数结果映射。
 * @param value 测试数据点数值
 */
function okOutcomes(value: number): Outcomes {
  return new Map([
    [
      SLOT_KEY,
      {
        state: 'ok',
        points: [{ t: 1, v: value }],
        isTruncated: false,
        isStale: false,
      },
    ],
  ])
}

/** 一次没落地的取数：用例自己决定它什么时候、以什么结果落地。 */
interface Pending {
  requests: readonly SeriesRequest[]
  signal: AbortSignal
  settle: (outcomes: Outcomes) => void
  fail: (reason: unknown) => void
}

/**
 * 构造记录调用并手动控制结算时机的批量序列读取器。
 * @param calls 用于收集挂起调用记录的数组
 */
function recordingReader(calls: Pending[]): SeriesReader {
  return (requests, signal) =>
    new Promise<Outcomes>((resolve, reject) => {
      calls.push({ requests, signal, settle: resolve, fail: reject })
    })
}

/**
 * 在指定响应式作用域内执行工厂函数并返回结果。
 * @param scope Vue 响应式作用域
 * @param factory 待执行的初始化工厂函数
 */
function runInScope<T>(scope: EffectScope, factory: () => T): T {
  const value = scope.run(factory)
  if (value === undefined) throw new Error('作用域没跑起来')
  return value
}

/** 时序槽驱动器测试夹具句柄。 */
interface Harness {
  scope: EffectScope
  calls: Pending[]
  slots: { value: ReadonlyMap<string, BindingSlot> }
  bindings: { value: readonly BindingPayload[] }
  epoch: { value: number }
}

/**
 * 装一格驱动器，绑定与节拍都可以在用例里改。
 * @param options 初始绑定；`wired` 为假时不装批量取数口
 */
function harness(options?: {
  bindings?: readonly BindingPayload[]
  wired?: boolean
}): Harness {
  const calls: Pending[] = []
  const bindings = ref<readonly BindingPayload[]>(
    options?.bindings ?? [seriesBinding('1h')],
  )
  const epoch = ref(0)
  const reader = options?.wired === false ? undefined : recordingReader(calls)
  const scope = effectScope()
  const slots = runInScope(scope, () =>
    useSeriesSlots({
      specs: () => SPECS,
      bindings: () => bindings.value,
      read: () => reader,
      epoch: () => epoch.value,
    }),
  )
  return { scope, calls, slots, bindings, epoch }
}

/** 验证批量发起请求、等待状态与未装配读取器时的行为。 */
describe('发起一轮取数', () => {
  /** 验证全部时序槽合并进单次批量请求。 */
  it('一次收一批：全部时序槽并成同一次请求', () => {
    const first = seriesBinding('1h')
    const second = fakeBinding({
      id: 'b-2',
      fieldKey: 'seriesValues[1].series',
      sourceKind: 'archive',
      detailJson: { nodeKey: 'src:p1', range: { lastWindow: '1h' } },
    })
    const { calls, scope } = harness({ bindings: [first, second] })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.requests.map((request) => request.fieldKey)).toEqual([
      SLOT_KEY,
      'seriesValues[1].series',
    ])
    scope.stop()
  })

  /** 验证结果返回前槽位保持等待状态。 */
  it('首帧到之前是等首帧，不是空图', () => {
    const { slots, scope } = harness()

    expect(slots.value.get(SLOT_KEY)).toEqual({ state: 'pending' })
    scope.stop()
  })

  /** 验证取数成功后按槽键更新槽表。 */
  it('取回来的序列按槽键落到槽表上', async () => {
    const { calls, slots, scope } = harness()

    calls[0]?.settle(okOutcomes(7))
    await flushPromises()

    expect(slots.value.get(SLOT_KEY)).toMatchObject({ state: 'ok', value: 7 })
    scope.stop()
  })

  /** 验证未提供批量读取器时不接管任何槽位。 */
  it('没装批量取数口时一条槽都不接管', () => {
    const { calls, slots, scope } = harness({ wired: false })

    expect(calls).toHaveLength(0)
    expect(slots.value.size).toBe(0)
    scope.stop()
  })

  /** 验证缺少取数说明的时序槽直接落 error 且不发起请求。 */
  it('时序槽没有取数说明时不发请求，就地落 error', () => {
    const bare = fakeBinding({
      id: 'b-bare',
      fieldKey: SLOT_KEY,
      sourceKind: 'opcua',
      nodeKey: 'src:p0',
    })
    const { calls, slots, scope } = harness({ bindings: [bare] })

    expect(calls).toHaveLength(0)
    expect(slots.value.get(SLOT_KEY)).toEqual({
      state: 'error',
      message: '这一档来源给不出历史序列',
    })
    scope.stop()
  })
})

/** 验证绑定切换、作废、销毁及迟到响应场景下的竞态防护。 */
describe('竞态防护', () => {
  /** 验证绑定键变化时取消当前在飞请求并重新发起。 */
  it('键一变就作废在飞的那一次', async () => {
    const { calls, bindings, scope } = harness()

    bindings.value = [seriesBinding('24h')]
    await nextTick()

    expect(calls[0]?.signal.aborted).toBe(true)
    expect(calls).toHaveLength(2)
    expect(calls[1]?.signal.aborted).toBe(false)
    scope.stop()
  })

  /** 验证已取消请求的迟到成功响应不会覆写当前状态。 */
  it('作废了的那一次即使拿到了结果也不许写回', async () => {
    const { calls, slots, bindings, scope } = harness()

    bindings.value = [seriesBinding('24h')]
    await nextTick()
    calls[0]?.settle(okOutcomes(1))
    await flushPromises()

    expect(slots.value.get(SLOT_KEY)).toEqual({ state: 'pending' })

    calls[1]?.settle(okOutcomes(2))
    await flushPromises()

    expect(slots.value.get(SLOT_KEY)).toMatchObject({ value: 2 })
    scope.stop()
  })

  /** 验证已取消请求的迟到失败响应不会覆写当前状态。 */
  it('作废了的那一次失败了也不许写回', async () => {
    const { calls, slots, bindings, scope } = harness()

    bindings.value = [seriesBinding('24h')]
    await nextTick()
    calls[0]?.fail(new Error('早就不要了'))
    await flushPromises()

    expect(slots.value.get(SLOT_KEY)).toEqual({ state: 'pending' })
    scope.stop()
  })

  /** 验证写入槽表结果不会再次触发新的取数请求。 */
  it('写槽不会再驱动一次取数', async () => {
    const { calls, slots, scope } = harness()

    calls[0]?.settle(okOutcomes(7))
    await flushPromises()
    await nextTick()

    expect(slots.value.get(SLOT_KEY)).toMatchObject({ state: 'ok' })
    expect(calls).toHaveLength(1)
    scope.stop()
  })

  /** 验证作用域销毁时取消正在进行的请求。 */
  it('作用域销毁时把在飞的那一次全量作废', () => {
    const { calls, scope } = harness()

    scope.stop()

    expect(calls[0]?.signal.aborted).toBe(true)
  })

  /** 验证作用域销毁后的迟到响应不会更新槽表。 */
  it('销毁之后回来的结果不写槽表', async () => {
    const { calls, slots, scope } = harness()

    scope.stop()
    calls[0]?.settle(okOutcomes(9))
    await flushPromises()

    expect(slots.value.get(SLOT_KEY)).toEqual({ state: 'pending' })
  })

  /** 验证同签名切回后早期请求的迟到失败或陈旧结果不覆写最新轮次。 */
  it('同签名切回后首次请求的迟到失败或陈旧结果不覆写最新轮次', async () => {
    const { calls, slots, bindings, scope } = harness()

    bindings.value = [seriesBinding('24h')]
    await nextTick()
    bindings.value = [seriesBinding('1h')]
    await nextTick()
    expect(calls).toHaveLength(3)

    calls[2]?.settle(okOutcomes(30))
    await flushPromises()
    expect(slots.value.get(SLOT_KEY)).toMatchObject({ state: 'ok', value: 30 })

    calls[0]?.fail(new Error('The operation was aborted.'))
    await flushPromises()
    expect(slots.value.get(SLOT_KEY)).toMatchObject({ state: 'ok', value: 30 })

    const second = harness()
    second.bindings.value = [seriesBinding('24h')]
    await nextTick()
    second.bindings.value = [seriesBinding('1h')]
    await nextTick()
    second.calls[2]?.settle(okOutcomes(99))
    await flushPromises()
    second.calls[0]?.settle(okOutcomes(1))
    await flushPromises()
    expect(second.slots.value.get(SLOT_KEY)).toMatchObject({
      state: 'ok',
      value: 99,
    })

    scope.stop()
    second.scope.stop()
  })
})

/** 验证刷新节拍递增时的重取与数据沿用策略。 */
describe('刷新节拍', () => {
  /** 验证节拍递增触发新一轮批量请求。 */
  it('节拍一跳就重取一轮', async () => {
    const { calls, epoch, scope } = harness()

    calls[0]?.settle(okOutcomes(1))
    await flushPromises()
    epoch.value += 1
    await nextTick()

    expect(calls).toHaveLength(2)
    scope.stop()
  })

  /** 验证同绑定刷新期间沿用上一轮曲线结果。 */
  it('重取期间沿用上一轮的曲线，不打回等首帧', async () => {
    const { calls, slots, epoch, scope } = harness()

    calls[0]?.settle(okOutcomes(1))
    await flushPromises()
    epoch.value += 1
    await nextTick()

    expect(slots.value.get(SLOT_KEY)).toMatchObject({ state: 'ok', value: 1 })
    scope.stop()
  })

  /** 验证变更取数说明时不沿用旧绑定曲线。 */
  it('换了取数说明时不沿用，避免短暂画出上一条绑定的曲线', async () => {
    const { calls, slots, bindings, scope } = harness()

    calls[0]?.settle(okOutcomes(1))
    await flushPromises()
    bindings.value = [seriesBinding('24h')]
    await nextTick()

    expect(slots.value.get(SLOT_KEY)).toEqual({ state: 'pending' })
    scope.stop()
  })
})

/** 验证批量请求失败与结果缺项时的错误处理。 */
describe('取不到的时候', () => {
  /** 验证整批请求失败时所有槽落 error 并携带错误原因。 */
  it('整批失败时每一条都落 error 而不是空序列', async () => {
    const { calls, slots, scope } = harness()

    calls[0]?.fail(new Error('端点 503'))
    await flushPromises()

    expect(slots.value.get(SLOT_KEY)).toEqual({
      state: 'error',
      message: '端点 503',
    })
    scope.stop()
  })

  /** 验证响应缺少某个槽键时该槽落 error。 */
  it('回表里少了这一条也算取不到', async () => {
    const { calls, slots, scope } = harness()

    calls[0]?.settle(new Map())
    await flushPromises()

    expect(slots.value.get(SLOT_KEY)).toEqual({
      state: 'error',
      message: '取数没有回这一条',
    })
    scope.stop()
  })
})
