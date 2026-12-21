/**
 * @fileoverview 时序槽取数计划、去重键、结果转换与首轮沿用逻辑测试。
 */
import type { BindingSpec, HistoryPoint, SeriesOutcome } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  PENDING_SLOT,
  detailKeyOf,
  openingSlots,
  planSeries,
  readErrorMessage,
  slotOfOutcome,
  slotKeyOf,
  slotsOfFailure,
  slotsOfOutcomes,
  type SeriesPlan,
} from '../src/seriesSlots'
import { fakeBinding } from '../src/testing/fixtures'

// 测试用绑定声明列表
const SPECS: readonly BindingSpec[] = [
  {
    key: 'seriesValues',
    label: '系列',
    dataType: 'number',
    isArray: true,
    isEntityPinned: true,
    arrayFields: [
      { key: 'series', label: '曲线', dataType: 'number', isTimeSeries: true },
      { key: 'latest', label: '末值', dataType: 'number' },
    ],
  },
  { key: 'power', label: '功率', dataType: 'number' },
]

/**
 * 构造带历史取数说明的时序槽绑定。
 * @param index 数组行索引
 * @param lastWindow 查询时间窗口标识
 */
function seriesBinding(index: number, lastWindow: string) {
  return fakeBinding({
    id: `b-${index}`,
    fieldKey: `seriesValues[${index}].series`,
    sourceKind: 'archive',
    detailJson: { nodeKey: `src:p${index}`, range: { lastWindow } },
  })
}

/**
 * 构造不含历史取数说明的时序槽绑定。
 * @param index 数组行索引
 */
function bareSeriesBinding(index: number) {
  return fakeBinding({
    id: `bare-${index}`,
    fieldKey: `seriesValues[${index}].series`,
    sourceKind: 'opcua',
    nodeKey: `src:p${index}`,
  })
}

/**
 * 使用测试声明列表生成时序取数计划。
 * @param bindings 待规划的绑定列表
 * @param epoch 刷新节拍编号
 */
function planOf(
  bindings: readonly ReturnType<typeof seriesBinding>[],
  epoch = 0,
): SeriesPlan {
  return planSeries({ specs: SPECS, bindings, epoch })
}

// 预设历史数据点列表
const OK_POINTS: readonly HistoryPoint[] = [
  { t: 1, v: 10 },
  { t: 2, v: 20 },
]

// 预设成功读取结果
const OK_OUTCOME: SeriesOutcome = {
  state: 'ok',
  points: OK_POINTS,
  isTruncated: false,
  isStale: false,
}

/** 验证时序取数计划的槽位筛选与请求构建规则。 */
describe('排取数计划', () => {
  /** 验证仅选取清单中声明为时序的槽位。 */
  it('只挑清单声明为时序的那些槽', () => {
    const plan = planOf([
      seriesBinding(0, '1h'),
      fakeBinding({
        id: 'b-latest',
        fieldKey: 'seriesValues[0].latest',
        sourceKind: 'archive',
        detailJson: { nodeKey: 'src:p0', range: { lastWindow: '1h' } },
      }),
      fakeBinding({
        id: 'b-power',
        fieldKey: 'power',
        sourceKind: 'archive',
        detailJson: { nodeKey: 'src:p9', range: { lastWindow: '1h' } },
      }),
    ])

    expect(plan.requests.map((request) => request.fieldKey)).toEqual([
      'seriesValues[0].series',
    ])
  })

  /** 验证未在清单中声明的槽键被忽略。 */
  it('清单里根本没有的槽键不进计划', () => {
    const plan = planOf([
      fakeBinding({
        id: 'b-ghost',
        fieldKey: 'ghostValues[0].series',
        sourceKind: 'archive',
        detailJson: { nodeKey: 'src:p0', range: { lastWindow: '1h' } },
      }),
    ])

    expect(plan.requests).toEqual([])
    expect(plan.resolved.size).toBe(0)
  })

  /** 验证缺乏取数说明的时序槽直接落 error 且不发起请求。 */
  it('时序槽没有取数说明就地落 error，不发请求也不给空序列', () => {
    const plan = planOf([bareSeriesBinding(0)])

    expect(plan.requests).toEqual([])
    expect(plan.resolved.get('seriesValues[0].series')).toEqual({
      state: 'error',
      message: '这一档来源给不出历史序列',
    })
  })

  /** 验证请求保留原始取数说明并与槽键一一对应。 */
  it('请求带的是取数说明原文，槽键原样对号', () => {
    const plan = planOf([seriesBinding(2, '24h')])

    expect(plan.requests).toEqual([
      {
        fieldKey: 'seriesValues[2].series',
        detail: { nodeKey: 'src:p2', range: { lastWindow: '24h' } },
      },
    ])
  })
})

/** 验证计划签名与取数身份键的去重规则。 */
describe('去重键', () => {
  /** 验证刷新节拍变化会改变计划签名。 */
  it('节拍一跳签名就变', () => {
    const first = planOf([seriesBinding(0, '1h')], 1)
    const second = planOf([seriesBinding(0, '1h')], 2)

    expect(second.signature).not.toBe(first.signature)
  })

  /** 验证取数身份键不受刷新节拍影响。 */
  it('取数身份不含节拍，跨节拍认得出还是同一条绑定', () => {
    const binding = seriesBinding(0, '1h')

    expect(slotKeyOf(binding, 1)).not.toBe(slotKeyOf(binding, 2))
    expect(planOf([binding], 1).detailKeys.get(binding.fieldKey)).toBe(
      planOf([binding], 2).detailKeys.get(binding.fieldKey),
    )
  })

  /** 验证时间窗口变化会改变计划签名。 */
  it('换了窗口就是换了一次取数', () => {
    expect(planOf([seriesBinding(0, '1h')]).signature).not.toBe(
      planOf([seriesBinding(0, '24h')]).signature,
    )
  })

  /** 验证取数说明对象的键顺序不影响身份键。 */
  it('取数说明的键序不影响身份', () => {
    const ordered = fakeBinding({
      id: 'b-a',
      fieldKey: 'seriesValues[0].series',
      sourceKind: 'archive',
      detailJson: { nodeKey: 'src:p0', range: { lastWindow: '1h', limit: 5 } },
    })
    const shuffled = fakeBinding({
      id: 'b-b',
      fieldKey: 'seriesValues[0].series',
      sourceKind: 'archive',
      detailJson: { range: { limit: 5, lastWindow: '1h' }, nodeKey: 'src:p0' },
    })

    expect(detailKeyOf(shuffled)).toBe(detailKeyOf(ordered))
  })

  /** 验证缺乏取数说明的绑定与有效说明身份键不同。 */
  it('没有取数说明时身份里是一段空说明，与任何真说明都不同形', () => {
    expect(detailKeyOf(bareSeriesBinding(0))).not.toBe(
      detailKeyOf(seriesBinding(0, '1h')),
    )
  })

  /** 验证缺乏取数说明的槽也参与计划签名计算。 */
  it('没有取数说明的槽也进签名，加一条时签名跟着变', () => {
    expect(
      planOf([bareSeriesBinding(0), bareSeriesBinding(1)]).signature,
    ).not.toBe(planOf([bareSeriesBinding(0)]).signature)
  })

  /** 验证无时序槽时返回空签名。 */
  it('一条时序槽都没有时签名是空的', () => {
    expect(planOf([]).signature).toBe('')
  })

  /** 验证固定历史时间窗的点位归档绑定不受刷新节拍推进影响。 */
  it('固定历史时间窗的点位绑定不随全局节拍变化', () => {
    const fixed = fakeBinding({
      id: 'b-fixed',
      fieldKey: 'seriesValues[0].series',
      sourceKind: 'archive',
      detailJson: {
        nodeKey: 'src:p0',
        range: { fromMs: 1_000, toMs: 2_000 },
      },
    })
    expect(planOf([fixed], 1).signature).toBe(planOf([fixed], 5).signature)
  })

  /** 验证台账绑定优先按各自台账变更节拍决定签名变化。 */
  it('提供台账按表节拍时仅变更表的绑定签名变化', () => {
    const energy = fakeBinding({
      id: 'b-ds-1',
      fieldKey: 'seriesValues[0].series',
      sourceKind: 'dataset',
      detailJson: { datasetKey: 'ds:energy:kwh', range: { lastWindow: '7d' } },
    })
    const water = fakeBinding({
      id: 'b-ds-2',
      fieldKey: 'seriesValues[1].series',
      sourceKind: 'dataset',
      detailJson: { datasetKey: 'ds:water:flow', range: { lastWindow: '7d' } },
    })
    const epochs: Record<string, number> = { energy: 1, water: 1 }
    const datasetEpoch = (code: string) => epochs[code] ?? 0
    const before = planSeries({
      specs: SPECS,
      bindings: [energy, water],
      epoch: 1,
      datasetEpoch,
    })
    const globalTick = planSeries({
      specs: SPECS,
      bindings: [energy, water],
      epoch: 9,
      datasetEpoch,
    })
    expect(globalTick.signature).toBe(before.signature)
    epochs.energy = 2
    const afterEnergy = planSeries({
      specs: SPECS,
      bindings: [energy, water],
      epoch: 9,
      datasetEpoch,
    })
    expect(afterEnergy.signature).not.toBe(before.signature)
    expect(
      planSeries({
        specs: SPECS,
        bindings: [water],
        epoch: 1,
        datasetEpoch,
      }).signature,
    ).toBe(
      planSeries({
        specs: SPECS,
        bindings: [water],
        epoch: 9,
        datasetEpoch,
      }).signature,
    )
  })
})

/** 验证单个时序取数结果转换为绑定槽的规则。 */
describe('取数结论折成绑定槽', () => {
  /** 验证成功结果包含序列、末值且不含实时采样时刻。 */
  it('取到了就带上序列与末值，且不写采样时刻', () => {
    expect(slotOfOutcome(OK_OUTCOME)).toEqual({
      state: 'ok',
      value: 20,
      points: OK_POINTS,
      isTruncated: false,
      isStale: false,
    })
  })

  /** 验证空序列结果转换为 ok、空数组与 null 标量。 */
  it('窗内确实没数据是 ok + 空数组 + 空标量', () => {
    expect(
      slotOfOutcome({
        state: 'ok',
        points: [],
        isTruncated: false,
        isStale: false,
      }),
    ).toEqual({
      state: 'ok',
      value: null,
      points: [],
      isTruncated: false,
      isStale: false,
    })
  })

  /** 验证截断、截断方向与陈旧标记均保留在槽结果中。 */
  it('触顶、砍掉的那一头与降级三个标记原样带上来', () => {
    const slot = slotOfOutcome({
      state: 'ok',
      points: [{ t: 1, v: 1 }],
      isTruncated: true,
      truncatedSide: 'early',
      isStale: true,
    })

    expect(slot).toMatchObject({
      isTruncated: true,
      truncatedSide: 'early',
      isStale: true,
    })
  })

  /** 验证未提供截断方向时不生成该属性。 */
  it('取数侧说不出方向时不编一个：那个键整个不写', () => {
    const slot = slotOfOutcome({
      state: 'ok',
      points: [{ t: 1, v: 1 }],
      isTruncated: true,
      isStale: false,
    })

    expect(slot).not.toHaveProperty('truncatedSide')
  })

  /** 验证失败结果原样保留错误信息。 */
  it('取不到就说取不到', () => {
    expect(slotOfOutcome({ state: 'error', message: '端点 500' })).toEqual({
      state: 'error',
      message: '端点 500',
    })
  })
})

/** 验证批量取数结果映射回槽表的行为。 */
describe('把一批结论摊回槽表', () => {
  /** 验证返回的槽结果按槽键写入映射表。 */
  it('回来的那些按槽键对号入座', () => {
    const plan = planOf([seriesBinding(0, '1h')])
    const slots = slotsOfOutcomes(
      plan,
      new Map([['seriesValues[0].series', OK_OUTCOME]]),
    )

    expect(slots.get('seriesValues[0].series')).toMatchObject({ state: 'ok' })
  })

  /** 验证响应中缺失的请求槽记录为 error。 */
  it('请求发了却没回这一条，落 error 而不是留空', () => {
    const plan = planOf([seriesBinding(0, '1h')])
    const slots = slotsOfOutcomes(plan, new Map())

    expect(slots.get('seriesValues[0].series')).toEqual({
      state: 'error',
      message: '取数没有回这一条',
    })
  })

  /** 验证未发请求的错误槽保留在槽表中。 */
  it('给不出序列的那些槽照样摆在表里', () => {
    const plan = planOf([seriesBinding(0, '1h'), bareSeriesBinding(1)])
    const slots = slotsOfOutcomes(plan, new Map())

    expect(slots.get('seriesValues[1].series')).toEqual({
      state: 'error',
      message: '这一档来源给不出历史序列',
    })
  })

  /** 验证整批失败时为所有请求槽写入同一错误原因。 */
  it('整批失败时每一条都带上同一句原因', () => {
    const plan = planOf([seriesBinding(0, '1h'), seriesBinding(1, '1h')])
    const slots = slotsOfFailure(plan, '网断了')

    expect([...slots.values()]).toEqual([
      { state: 'error', message: '网断了' },
      { state: 'error', message: '网断了' },
    ])
  })
})

/** 验证新一轮取数启动时的初始槽位状态策略。 */
describe('开跑时先摆上的槽', () => {
  /** 验证取数身份未变时沿用上一轮结果。 */
  it('取数身份没变就沿用上一轮的结果，不打回等首帧', () => {
    const plan = planOf([seriesBinding(0, '1h')], 2)
    const previous = new Map([
      ['seriesValues[0].series', slotOfOutcome(OK_OUTCOME)],
    ])
    const carried = planOf([seriesBinding(0, '1h')], 1).detailKeys

    expect(
      openingSlots(plan, previous, carried).get('seriesValues[0].series'),
    ).toMatchObject({ state: 'ok' })
  })

  /** 验证取数说明变化时重置为等待状态。 */
  it('换了取数说明就回到等首帧，不许短暂画出上一条绑定的曲线', () => {
    const plan = planOf([seriesBinding(0, '24h')], 2)
    const previous = new Map([
      ['seriesValues[0].series', slotOfOutcome(OK_OUTCOME)],
    ])
    const carried = planOf([seriesBinding(0, '1h')], 1).detailKeys

    expect(
      openingSlots(plan, previous, carried).get('seriesValues[0].series'),
    ).toBe(PENDING_SLOT)
  })

  /** 验证首次请求无历史结果时统一处于等待状态。 */
  it('第一轮没有可沿用的结果，一律等首帧', () => {
    const plan = planOf([seriesBinding(0, '1h')])

    expect(
      openingSlots(plan, new Map(), new Map()).get('seriesValues[0].series'),
    ).toBe(PENDING_SLOT)
  })
})

/** 验证异常值到用户可读错误文案的提取规则。 */
describe('异常里那句话', () => {
  /** 验证 Error 对象带消息时返回其消息文本。 */
  it('异常带消息就用它', () => {
    expect(readErrorMessage(new Error('端点 503'))).toBe('端点 503')
  })

  /** 验证空消息 Error 返回兜底文案。 */
  it('消息是空串的异常也要说得出一句话', () => {
    expect(readErrorMessage(new Error(''))).toBe('取数失败')
  })

  /** 验证字符串异常直接返回原字符串。 */
  it('抛的是一个串就用那个串', () => {
    expect(readErrorMessage('超时')).toBe('超时')
  })

  /** 验证其他类型异常返回兜底文案。 */
  it('抛的是别的东西时给一句兜底', () => {
    expect(readErrorMessage({ code: 500 })).toBe('取数失败')
  })
})
