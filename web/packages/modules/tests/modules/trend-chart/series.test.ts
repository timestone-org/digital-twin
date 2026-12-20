/**
 * @fileoverview 验证趋势曲线的取值与状态层契约，包括槽键拼接、配置归一化、
 * 逐条四档状态、历史与实时末值合并、时间跨度、值签名及空态判定。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  ariaSummaryOf,
  buildSeriesViews,
  drawnViews,
  emptyStateOf,
  historyFieldKey,
  historyUnavailable,
  latestFieldKey,
  readSeriesItems,
  readTrendFormat,
  SERIES_ITEMS_KEY,
  SERIES_NOTES,
  seriesRowCounts,
  seriesRowLabels,
  signatureOf,
  spanOf,
  TREND_NO_HISTORY_TEXT,
  TREND_NO_POINTS_TEXT,
  type SeriesView,
} from '../../../src/modules/trend-chart/series'

import { stackWarningOf } from '../../../src/modules/trend-chart/option'

/** 槽位状态映射类型。 */
type Slots = Record<string, ModuleSlotMeta>

// 双系列测试配置
const TWO = [
  { name: '进水', unit: '℃' },
  { name: '回水', unit: '℃' },
]

/**
 * 生成按分钟递增的序列原始点。
 * @param values 各采样点数值
 */
function points(...values: number[]): { t: number; v: number }[] {
  return values.map((v, index) => ({ t: 1_000_000 + index * 60_000, v }))
}

/**
 * 构造单条系列的绑定值行对象。
 * @param series 历史系列末值标量
 * @param seriesPoints 历史时序点数组
 * @param latest 可选的实时末值
 */
function row(
  series: unknown,
  seriesPoints: unknown,
  latest?: unknown,
): Record<string, unknown> {
  return latest === undefined
    ? { series, seriesPoints }
    : { series, seriesPoints, latest }
}

/**
 * 构建趋势曲线系列视图列表。
 * @param config 趋势图配置对象
 * @param rows 原始系列行数组
 * @param slots 可选的槽位状态映射
 */
function build(
  config: Record<string, unknown>,
  rows: unknown,
  slots?: Slots,
): SeriesView[] {
  return buildSeriesViews({ config, rows, slots })
}

/**
 * 生成指定数量且状态均为成功的槽位状态映射。
 * @param count 系列数量
 */
function allOk(count: number): Slots {
  const slots: Slots = {}
  for (let index = 0; index < count; index += 1) {
    slots[historyFieldKey(index)] = { state: 'ok' }
  }
  return slots
}

/** 验证绑定槽键拼接、配置归一化与行元数据生成。 */
describe('槽键与配置归一化', () => {
  /** 验证历史与实时子槽键按下标生成。 */
  it('两个子槽的槽键各按下标拼，行号就是文档序', () => {
    expect(historyFieldKey(0)).toBe('seriesValues[0].series')
    expect(latestFieldKey(2)).toBe('seriesValues[2].latest')
  })

  /** 验证脏行补齐默认值且非法枚举选项回落。 */
  it('脏行不丢只补默认，名单外的档位回落', () => {
    const items = readSeriesItems([
      { name: '  甲  ', unit: ' ℃', precision: '1', axis: 'right' },
      null,
      { axis: 'middle', lineType: 'wavy' },
    ])

    expect(items[0]).toEqual({
      name: '甲',
      unit: ' ℃',
      precision: 1,
      color: '',
      axis: 'right',
      lineType: 'solid',
    })
    expect(items[1]?.name).toBe('')
    expect(items[2]?.axis).toBe('left')
    expect(items[2]?.lineType).toBe('solid')
  })

  /** 验证整块数值口径提供默认值并忽略非法精度。 */
  it('整块的数值口径有缺省，脏值不生效', () => {
    expect(readTrendFormat({ unit: 'kW', precision: 3 })).toEqual({
      unit: 'kW',
      precision: 3,
    })
    expect(readTrendFormat({ precision: 'x' })).toEqual({
      unit: '',
      precision: 2,
    })
  })

  /** 验证行标题与行数随系列配置生成。 */
  it('绑点面板上的行标题与行数都跟着配置里的系列走', () => {
    const config = { [SERIES_ITEMS_KEY]: [{ name: '甲' }, {}, { name: '甲' }] }

    expect(seriesRowLabels(config)).toEqual({
      'seriesValues[0].series': { title: '甲', id: '甲' },
      'seriesValues[1].series': { title: '第 2 条', id: '' },
      'seriesValues[2].series': { title: '甲#1', id: '甲' },
    })
    expect(seriesRowCounts(config)).toEqual({ seriesValues: 3 })
    expect(seriesRowCounts({})).toEqual({ seriesValues: 0 })
  })
})

/** 验证逐条系列的四种取数状态与截断提示。 */
describe('逐条四档', () => {
  /** 验证未配置来源的系列不进入视图输出。 */
  it('没配来源的那几条整条不进输出，图例也不会列它们', () => {
    const views = build({ [SERIES_ITEMS_KEY]: TWO }, [], {
      [historyFieldKey(0)]: { state: 'ok' },
    })

    expect(views.map((view) => view.legendName)).toEqual(['进水（窗内无数据）'])
  })

  /** 验证等待态与错误态均不输出曲线点并展示各自说明。 */
  it('等首帧与取不到各说各的，且都不画线', () => {
    const views = build(
      { [SERIES_ITEMS_KEY]: TWO },
      [row(1, points(1, 2)), row(2, points(3, 4))],
      {
        [historyFieldKey(0)]: { state: 'pending' },
        [historyFieldKey(1)]: { state: 'error', message: '表被删了' },
      },
    )

    expect(views.map((view) => view.note)).toEqual([
      SERIES_NOTES.pending,
      SERIES_NOTES.error,
    ])
    expect(views.map((view) => view.points.length)).toEqual([0, 0])
    expect(views[1]?.message).toBe('表被删了')
    expect(views[1]?.legendName).toBe('回水（读取失败）')
  })

  /** 验证成功但无点与读取失败状态互相区分。 */
  it('取到了但窗内没有点，与取不到分得开', () => {
    const views = build({ [SERIES_ITEMS_KEY]: TWO }, [row(null, [])], allOk(1))

    expect(views[0]?.state).toBe('ok')
    expect(views[0]?.note).toBe(SERIES_NOTES.empty)
  })

  /** 验证截断提示按早端、晚端与默认方向区分文案。 */
  it('触顶按砍掉的那一头说话，两个读侧方向相反', () => {
    const rows = [row(1, points(1, 2)), row(2, points(3, 4)), row(3, points(5))]
    const views = build({ [SERIES_ITEMS_KEY]: [{}, {}, {}] }, rows, {
      [historyFieldKey(0)]: {
        state: 'ok',
        isTruncated: true,
        truncatedSide: 'early',
      },
      [historyFieldKey(1)]: {
        state: 'ok',
        isTruncated: true,
        truncatedSide: 'late',
      },
      [historyFieldKey(2)]: { state: 'ok', isTruncated: true },
    })

    expect(views.map((view) => view.note)).toEqual([
      SERIES_NOTES.early,
      SERIES_NOTES.late,
      SERIES_NOTES.capped,
    ])
  })

  /** 验证未提供槽位元数据时依据序列存在性判定状态。 */
  it('没下发逐槽结论时按有没有序列判，设计态与独立挂载走这条', () => {
    const views = build({ [SERIES_ITEMS_KEY]: TWO }, [
      row(1, points(1, 2)),
      row(undefined, undefined),
    ])

    expect(views.map((view) => view.state)).toEqual(['ok'])
    expect(views[0]?.points).toHaveLength(2)
  })
})

/** 验证历史时序点清洗与实时末值合并规则。 */
describe('序列与实时末值', () => {
  /** 验证非有限时间戳或数值的采样点被过滤。 */
  it('时刻或值不是有限数的点整点丢掉', () => {
    const raw = [
      { t: 1, v: 2 },
      { t: 'x', v: 3 },
      { t: 4, v: null },
      { t: 5, v: Number.NaN },
      { t: 6, v: 7 },
    ]
    const views = build({ [SERIES_ITEMS_KEY]: [{}] }, [row(7, raw)], allOk(1))

    expect(views[0]?.points).toEqual([
      { t: 1, v: 2 },
      { t: 6, v: 7 },
    ])
  })

  /** 验证时间戳严格晚于末点的实时值被追加。 */
  it('末值的时刻严格晚于末点才接上去', () => {
    const config = { [SERIES_ITEMS_KEY]: [{}] }
    const later = build(config, [row(1, points(1, 2), 9)], {
      ...allOk(1),
      [latestFieldKey(0)]: { state: 'ok', timestampMs: 1_120_000 },
    })

    expect(later[0]?.points.at(-1)).toEqual({ t: 1_120_000, v: 9 })
    expect(later[0]?.lastValue).toBe(9)
  })

  /** 验证不晚于末点或缺失时间戳的实时值被忽略。 */
  it('时刻不晚于末点、或压根没有时刻，一律不接', () => {
    const config = { [SERIES_ITEMS_KEY]: [{}, {}] }
    const views = build(
      config,
      [row(1, points(1, 2), 9), row(1, points(1, 2), 9)],
      {
        ...allOk(2),
        [latestFieldKey(0)]: { state: 'ok', timestampMs: 1_000_000 },
        [latestFieldKey(1)]: { state: 'ok' },
      },
    )

    expect(views.map((view) => view.points.length)).toEqual([2, 2])
  })

  /** 验证非有限实时末值被忽略。 */
  it('末值本身不是有限数时不接', () => {
    const views = build(
      { [SERIES_ITEMS_KEY]: [{}] },
      [row(1, points(1), null)],
      {
        ...allOk(1),
        [latestFieldKey(0)]: { state: 'ok', timestampMs: 9_000_000 },
      },
    )

    expect(views[0]?.points).toHaveLength(1)
  })

  /** 验证堆叠面积样式不拼接实时末值以保持时间轴对齐。 */
  it('堆叠面积档不接实时末值，各条停在共有的最后一个历史桶上', () => {
    const config = { [SERIES_ITEMS_KEY]: TWO, chartStyle: 'stackedArea' }
    const views = build(
      config,
      [row(1, points(1, 2), 9), row(1, points(3, 4), 8)],
      {
        ...allOk(2),
        [latestFieldKey(0)]: { state: 'ok', timestampMs: 1_060_100 },
        [latestFieldKey(1)]: { state: 'ok', timestampMs: 1_060_250 },
      },
    )

    expect(views.map((view) => view.points.length)).toEqual([2, 2])
    expect(stackWarningOf(config, views)).toBe('')
  })

  /** 验证折线样式正常拼接实时末值。 */
  it('折线档照常接实时末值', () => {
    const config = { [SERIES_ITEMS_KEY]: [{}], chartStyle: 'line' }
    const views = build(config, [row(1, points(1, 2), 9)], {
      ...allOk(1),
      [latestFieldKey(0)]: { state: 'ok', timestampMs: 1_120_000 },
    })

    expect(views[0]?.points).toHaveLength(3)
  })

  /** 验证无历史点时实时末值单独构成单点序列。 */
  it('一个历史点都没有时，末值自己就是那条线的唯一一个点', () => {
    const views = build({ [SERIES_ITEMS_KEY]: [{}] }, [row(null, [], 5)], {
      ...allOk(1),
      [latestFieldKey(0)]: { state: 'ok', timestampMs: 9_000_000 },
    })

    expect(views[0]?.points).toEqual([{ t: 9_000_000, v: 5 }])
    expect(views[0]?.note).toBe('')
  })
})

/** 验证图例命名去重与逐条数值格式化优先级。 */
describe('名字与数值口径', () => {
  /** 验证缺省名称编号、重名后缀与原始上抛值保持独立。 */
  it('没起名的按第 N 条称呼，重名的按出现序加后缀，上抛的仍是原名', () => {
    const config = { [SERIES_ITEMS_KEY]: [{ name: '甲' }, { name: '甲' }, {}] }
    const views = build(
      config,
      [row(1, points(1)), row(2, points(2)), row(3, points(3))],
      allOk(3),
    )

    expect(views.map((view) => view.legendName)).toEqual([
      '甲',
      '甲#1',
      '第 3 条',
    ])
    expect(views.map((view) => view.emitValue)).toEqual(['甲', '甲', ''])
  })

  /** 验证逐条单位与小数位优先于全局默认值。 */
  it('逐条的单位与小数位优先，缺了才用整块那一份', () => {
    const config = {
      unit: 'kW',
      precision: 0,
      [SERIES_ITEMS_KEY]: [{ unit: '℃', precision: 2 }, {}],
    }
    const views = build(
      config,
      [row(1, points(1.234)), row(2, points(5.678))],
      allOk(2),
    )

    expect(views[0]?.lastText).toBe('1.23℃')
    expect(views[1]?.lastText).toBe('6kW')
  })
})

/** 验证时间跨度计算、数据签名与读屏摘要。 */
describe('跨度、签名与读屏摘要', () => {
  /** 验证时间跨度覆盖所有系列的最早与最晚采样点。 */
  it('跨度按取回来的点算，两条窗口不同的系列一起铺', () => {
    const views = build(
      { [SERIES_ITEMS_KEY]: TWO },
      [
        row(1, [{ t: 10, v: 1 }]),
        row(2, [
          { t: 100, v: 2 },
          { t: 400, v: 3 },
        ]),
      ],
      allOk(2),
    )

    expect(spanOf(views)).toBe(390)
    expect(spanOf([])).toBe(0)
  })

  /** 验证不同数据产生不同签名且相同数据签名稳定。 */
  it('不同序列产生不同签名，相同序列保持稳定', () => {
    const config = { [SERIES_ITEMS_KEY]: [{}] }
    const before = build(config, [row(1, points(1, 2))], allOk(1))
    const after = build(config, [row(1, points(1, 3))], allOk(1))

    expect(signatureOf(before)).not.toBe(signatureOf(after))
    expect(signatureOf(before)).toBe(
      signatureOf(build(config, [row(1, points(1, 2))], allOk(1))),
    )
    expect(signatureOf([])).toBe('')
  })

  /** 验证中间采样点变化也会更新数据签名。 */
  it('点数与末点不变时，中间点修订仍会改变签名', () => {
    const config = { [SERIES_ITEMS_KEY]: [{}] }
    const before = build(config, [row(3, points(1, 2, 3))], allOk(1))
    const after = build(config, [row(3, points(1, 9, 3))], allOk(1))

    expect(signatureOf(before)).not.toBe(signatureOf(after))
  })

  /** 验证读屏摘要包含已绘制及未绘制系列数量说明。 */
  it('读屏摘要连没画出来的那几条一起报，图例关得掉它关不掉', () => {
    const views = build(
      { [SERIES_ITEMS_KEY]: TWO },
      [row(1, points(1, 2)), row(2, [])],
      allOk(2),
    )

    expect(ariaSummaryOf(views)).toContain('共 1 条')
    expect(ariaSummaryOf(views)).toContain('另有 1 条')
    expect(ariaSummaryOf([])).toBe('')
    expect(
      ariaSummaryOf(build({ [SERIES_ITEMS_KEY]: TWO }, [row(1, [])], allOk(1))),
    ).toContain('暂无可绘制的曲线')
  })

  /** 验证仅成功且包含至少一个点的系列计入可绘制集合。 */
  it('画得出线的判据是 ok 且至少有一个点', () => {
    const views = build(
      { [SERIES_ITEMS_KEY]: TWO },
      [row(1, points(1)), row(2, points(2))],
      {
        [historyFieldKey(0)]: { state: 'ok' },
        [historyFieldKey(1)]: { state: 'error' },
      },
    )

    expect(drawnViews(views)).toHaveLength(1)
  })
})

/** 验证空态判定与提示文案区分规则。 */
describe('三种空态各说各的话', () => {
  const config = { [SERIES_ITEMS_KEY]: TWO, emptyText: '还没接上' }

  /** 验证存在可绘制曲线时返回非空态。 */
  it('画得出线就不是空态', () => {
    const views = build(config, [row(1, points(1))], allOk(1))

    expect(emptyStateOf(config, views)).toEqual({ isEmpty: false, text: '' })
  })

  /** 验证缺少历史取数能力时返回无历史能力提示。 */
  it('每一条都被同步读取器退回来时，说清这一页没有历史取数', () => {
    const refusal = '序列要异步取数，画布上不展开'
    const views = build(config, [row(1, []), row(2, [])], {
      [historyFieldKey(0)]: { state: 'error', message: refusal },
      [historyFieldKey(1)]: { state: 'error', message: refusal },
    })

    expect(historyUnavailable(views)).toBe(true)
    expect(emptyStateOf(config, views).text).toBe(TREND_NO_HISTORY_TEXT)
  })

  /** 验证查询无点与等待接入状态返回各自文案。 */
  it('取到了但窗内没有点，与还没接上分得开', () => {
    const empty = build(config, [row(null, [])], allOk(1))

    expect(emptyStateOf(config, empty).text).toBe(TREND_NO_POINTS_TEXT)

    const pending = build(config, [row(null, [])], {
      [historyFieldKey(0)]: { state: 'pending' },
    })

    expect(emptyStateOf(config, pending).text).toBe('还没接上')
  })

  /** 验证空态文案为空白时回落默认提示。 */
  it('空态文案被清空时回落一句现成的话，不留一条空白', () => {
    const views = build({ [SERIES_ITEMS_KEY]: TWO }, [], {})

    expect(historyUnavailable(views)).toBe(false)
    expect(emptyStateOf({ emptyText: '   ' }, views).text).toBe('暂无数据')
  })
})
