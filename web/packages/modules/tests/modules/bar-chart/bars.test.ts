/**
 * @fileoverview 验证对比柱图取值层的配置归一化、实时与历史视图构建、占比计算、状态标注、空态、读屏摘要与绑定派生契约。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  ariaSummaryOf,
  BAR_EMPTY_TEXT,
  BAR_HISTORY_EMPTY_TEXT,
  BAR_ITEMS_KEY,
  BAR_NOTES,
  BAR_SERIES_FIELD,
  BAR_SLOT_KEY,
  BAR_VALUE_FIELD,
  barFieldKey,
  barRowCounts,
  barRowLabels,
  buildBarViews,
  cellText,
  emptyStateOf,
  historyUnavailable,
  readBarFormat,
  readBarItems,
  readValueSource,
  shareText,
  signatureOf,
  type BarChartView,
} from '../../../src/modules/bar-chart/bars'

const HOUR = 3_600_000 // 单小时毫秒数
const BASE = new Date(2026, 2, 4, 9, 0, 0).getTime() // 基准本地时间戳

/** 槽位元信息映射表。 */
type Slots = Record<string, ModuleSlotMeta>

// 示例三组数据配置
const THREE = [
  { name: '1# 线', unit: 't' },
  { name: '2# 线', unit: 't' },
  { name: '3# 线', unit: 't' },
]

/**
 * 构造逐行绑定指定子槽的槽位元信息表。
 * @param field 子槽字段名
 * @param states 各行槽位状态列表
 * @param extra 附加槽位元信息
 */
function slotsFor(
  field: string,
  states: readonly ('ok' | 'pending' | 'error')[],
  extra: Slots = {},
): Slots {
  const slots: Slots = { ...extra }
  states.forEach((state, index) => {
    slots[barFieldKey(index, field)] = { state }
  })
  return slots
}

/**
 * 构造实时模式对比柱图视图模型。
 * @param config 模块配置
 * @param numbers 各行实时读数
 * @param states 各行槽位状态
 * @param extra 附加槽位元信息
 */
function liveView(
  config: Record<string, unknown>,
  numbers: readonly unknown[],
  states: readonly ('ok' | 'pending' | 'error')[] = [],
  extra: Slots = {},
): BarChartView {
  return buildBarViews({
    config,
    rows: numbers.map((value) => ({ [BAR_VALUE_FIELD]: value })),
    slots: slotsFor(
      BAR_VALUE_FIELD,
      numbers.map((_, index) => states[index] ?? 'ok'),
      extra,
    ),
  })
}

/**
 * 构造历史模式对比柱图视图模型。
 * @param config 模块配置
 * @param rows 各行时间序列点数组
 * @param states 各行槽位状态
 * @param messages 各行状态消息
 */
function historyView(
  config: Record<string, unknown>,
  rows: readonly (readonly { t: number; v: unknown }[] | undefined)[],
  states: readonly ('ok' | 'pending' | 'error')[] = [],
  messages: readonly string[] = [],
): BarChartView {
  const slots = slotsFor(
    BAR_SERIES_FIELD,
    rows.map((_, index) => states[index] ?? 'ok'),
  )
  messages.forEach((message, index) => {
    slots[barFieldKey(index, BAR_SERIES_FIELD)] = {
      state: states[index] ?? 'ok',
      message,
    }
  })
  return buildBarViews({
    config: { ...config, valueSource: 'history' },
    rows: rows.map((points) => ({ [`${BAR_SERIES_FIELD}Points`]: points })),
    slots,
  })
}

const SYNC_REFUSAL = '序列要异步取数，画布上不展开' // 同步读取器拒绝序列来源的文案

const BASE_CONFIG = { [BAR_ITEMS_KEY]: THREE } // 基础测试配置

/** 验证行配置、来源与数值格式归一化行为。 */
describe('行列表的归一化', () => {
  /** 验证缺失字段补默认值且异常行保留占位。 */
  it('缺什么补什么，脏行不丢：丢一行会让其后每条绑定改喂另一行', () => {
    expect(readBarItems([{ name: ' 甲 ' }, 7, null])).toEqual([
      {
        name: '甲',
        unit: '',
        precision: null,
        color: '',
        stack: '',
        plot: 'bar',
        axis: 'left',
      },
      {
        name: '',
        unit: '',
        precision: null,
        color: '',
        stack: '',
        plot: 'bar',
        axis: 'left',
      },
      {
        name: '',
        unit: '',
        precision: null,
        color: '',
        stack: '',
        plot: 'bar',
        axis: 'left',
      },
    ])
  })

  /** 验证单位保留空格而名称与颜色去除首尾空格。 */
  it('单位不去首尾空格，名字与颜色去：「° C」是显式的排版意图', () => {
    const [item] = readBarItems([{ unit: ' ° C', color: ' var(--x) ' }])

    expect(item?.unit).toBe(' ° C')
    expect(item?.color).toBe('var(--x)')
  })

  /** 验证非法画法与挂轴值回落到默认档位。 */
  it('画法与挂轴不在名单里的一律回落，不让脏数据挑走一档语义', () => {
    const [item] = readBarItems([{ plot: 'area', axis: 'top' }])

    expect(item?.plot).toBe('bar')
    expect(item?.axis).toBe('left')
  })

  /** 验证取数来源与数值格式默认取值。 */
  it('取数来源与数值口径各有缺省', () => {
    expect(readValueSource({})).toBe('live')
    expect(readValueSource({ valueSource: 'history' })).toBe('history')
    expect(readValueSource({ valueSource: 'guess' })).toBe('live')
    expect(readBarFormat({})).toEqual({ unit: '', precision: 2 })
    expect(readBarFormat({ unit: 'kW', precision: 0 })).toEqual({
      unit: 'kW',
      precision: 0,
    })
  })
})

/** 验证实时模式视图构建与占比规则。 */
describe('实时档', () => {
  /** 验证实时模式类目取行名且每行仅占自身槽位。 */
  it('类目是各行的名字，一行只在自己那一格上有读数', () => {
    const view = liveView(BASE_CONFIG, [30, 10, 20])

    expect(view.source).toBe('live')
    expect(view.categories).toEqual(['1# 线', '2# 线', '3# 线'])
    expect(view.series.map((series) => series.data)).toEqual([
      [30, null, null],
      [null, 10, null],
      [null, null, 20],
    ])
  })

  /** 验证未配置来源的行不出现在输出系列与类目中。 */
  it('没配来源的那几行整行不进输出，图例也就不列它们', () => {
    const view = buildBarViews({
      config: BASE_CONFIG,
      rows: [{ value: 30 }],
      slots: { [barFieldKey(0, BAR_VALUE_FIELD)]: { state: 'ok' } },
    })

    expect(view.series.map((series) => series.legendName)).toEqual(['1# 线'])
    expect(view.categories).toEqual(['1# 线'])
  })

  /** 验证非就绪行保留系列项并附带状态后缀与空数据。 */
  it('非 ok 的那几行 series 照常留着、data 给空数组，名字带上原因', () => {
    const view = liveView(BASE_CONFIG, [30, 10, 20], ['ok', 'pending', 'error'])

    expect(view.series.map((series) => series.legendName)).toEqual([
      '1# 线',
      `2# 线（${BAR_NOTES.pending}）`,
      `3# 线（${BAR_NOTES.error}）`,
    ])
    expect(view.series.map((series) => series.data)).toEqual([
      [30, null, null],
      [],
      [],
    ])
  })

  /** 验证实时负值读数原样保留。 */
  it('负值照实带下去，不取绝对值', () => {
    const view = liveView(BASE_CONFIG, [-40, 60])

    expect(view.series[0]?.data[0]).toBe(-40)
  })

  /** 验证实时占比以全部行之和作为分母。 */
  it('百分比的分母是全部行的合计：按列归一会让每根柱都恒等于 100%', () => {
    const view = liveView(BASE_CONFIG, [30, 10, 60])

    expect(view.series.map((series) => series.shares[series.index])).toEqual([
      30, 10, 60,
    ])
  })

  /** 验证合计非正时占比全部返回空。 */
  it('合计不大于 0 时一格占比都算不出来，而不是画成 0%', () => {
    const view = liveView(BASE_CONFIG, [0, 0])

    expect(view.series.flatMap((series) => series.shares)).toEqual([
      null,
      null,
      null,
      null,
    ])
  })

  /** 验证实时读数含负值时整列占比置空。 */
  it('实时读数含负值时整列不计算占比', () => {
    const view = liveView(BASE_CONFIG, [100, -20])

    expect(view.series.map((series) => series.shares)).toEqual([
      [null, null],
      [null, null],
    ])
  })

  /** 验证匿名行按序号命名且重名行自动去重。 */
  it('没起名的那几行按「第 N 行」称呼，重名的按出现序去重', () => {
    const config = {
      [BAR_ITEMS_KEY]: [{ name: '甲' }, { name: '甲' }, {}],
    }
    const view = liveView(config, [1, 2, 3])

    expect(view.series.map((series) => series.legendName)).toEqual([
      '甲',
      '甲#1',
      '第 3 行',
    ])
    expect(view.series.map((series) => series.emitValue)).toEqual([
      '甲',
      '甲',
      '',
    ])
  })
})

/** 验证历史模式序列对齐与占比计算规则。 */
describe('历史档', () => {
  /** 验证历史类目轴取时刻并集并对缺格补空。 */
  it('类目是几行时刻的并集，逐行按时刻对齐、缺格留 null', () => {
    const view = historyView(BASE_CONFIG, [
      [
        { t: BASE, v: 1 },
        { t: BASE + HOUR, v: 2 },
      ],
      [{ t: BASE + HOUR, v: 3 }],
    ])

    expect(view.source).toBe('history')
    expect(view.categories).toEqual(['09:00', '10:00'])
    expect(view.series.map((series) => series.data)).toEqual([
      [1, 2],
      [null, 3],
    ])
  })

  /** 验证成功返回空序列时使用空窗文案且保持就绪态。 */
  it('取到了但窗内一格都没有，与「取不到」是两句不同的话', () => {
    const view = historyView(
      BASE_CONFIG,
      [[{ t: BASE, v: 1 }], []],
      ['ok', 'ok'],
    )

    expect(view.series[1]?.legendName).toBe(`2# 线（${BAR_NOTES.empty}）`)
    expect(view.series[1]?.state).toBe('ok')
  })

  /** 验证历史占比按列归一且全缺列保持空值。 */
  it('百分比按列归一，一整列全缺时整列留空而不是画成 0%', () => {
    const view = historyView(BASE_CONFIG, [
      [
        { t: BASE, v: 30 },
        { t: BASE + HOUR, v: null },
      ],
      [
        { t: BASE, v: 10 },
        { t: BASE + HOUR, v: null },
      ],
    ])

    expect(view.series.map((series) => series.shares)).toEqual([
      [75, null],
      [25, null],
    ])
  })

  /** 验证历史占比分母排除折线行且折线本身无占比。 */
  it('百分比的分母不算折线行，折线行本身不给占比', () => {
    const config = {
      [BAR_ITEMS_KEY]: [
        { name: 'A' },
        { name: 'B' },
        { name: '达标率', plot: 'line' },
      ],
    }
    const view = historyView(config, [
      [{ t: BASE, v: 300 }],
      [{ t: BASE, v: 100 }],
      [{ t: BASE, v: 95 }],
    ])

    expect(view.series.map((series) => series.shares)).toEqual([
      [75],
      [25],
      [null],
    ])
  })

  /** 验证不同堆叠组各自独立归一化占比。 */
  it('百分比按堆分别归一，每个堆各自到 100%', () => {
    const config = {
      [BAR_ITEMS_KEY]: [
        { name: 'A', stack: 'g1' },
        { name: 'B', stack: 'g1' },
        { name: 'C', stack: 'g2' },
        { name: 'D', stack: 'g2' },
      ],
    }
    const view = historyView(config, [
      [{ t: BASE, v: 30 }],
      [{ t: BASE, v: 10 }],
      [{ t: BASE, v: 1 }],
      [{ t: BASE, v: 3 }],
    ])

    expect(view.series.map((series) => series.shares)).toEqual([
      [75],
      [25],
      [25],
      [75],
    ])
  })

  /** 验证历史列合计非正时占比留空。 */
  it('一整列加起来不大于 0 时也整列留空：占比对零和没有几何意义', () => {
    const view = historyView(BASE_CONFIG, [
      [{ t: BASE, v: 10 }],
      [{ t: BASE, v: -10 }],
    ])

    expect(view.series.map((series) => series.shares)).toEqual([[null], [null]])
  })

  /** 验证历史列含负值时即便总和为正也不计算占比。 */
  it('历史列含负值但合计为正时仍不计算占比', () => {
    const view = historyView(BASE_CONFIG, [
      [{ t: BASE, v: 100 }],
      [{ t: BASE, v: -20 }],
    ])

    expect(view.series.map((series) => series.shares)).toEqual([[null], [null]])
  })

  /** 验证非数组序列值按空序列处理。 */
  it('注入袋里不是一串点时按「这一行没有序列」处理', () => {
    const view = buildBarViews({
      config: { ...BASE_CONFIG, valueSource: 'history' },
      rows: [{ seriesPoints: 'nope' }],
      slots: { [barFieldKey(0, BAR_SERIES_FIELD)]: { state: 'ok' } },
    })

    expect(view.categories).toEqual([])
    expect(view.series[0]?.legendName).toBe(`1# 线（${BAR_NOTES.empty}）`)
  })
})

/** 验证同时绑定实时与历史两路时的忽略提示。 */
describe('两路都绑了的时候', () => {
  /** 验证实时模式标注历史子槽被忽略。 */
  it('实时档标出历史那一路被忽略了', () => {
    const view = liveView(BASE_CONFIG, [30], ['ok'], {
      [barFieldKey(0, BAR_SERIES_FIELD)]: { state: 'ok' },
    })

    expect(view.series[0]?.legendName).toBe(
      `1# 线（${BAR_NOTES.ignoredHistory}）`,
    )
  })

  /** 验证历史模式叠加状态与忽略实时子槽提示。 */
  it('历史档标出实时那一路被忽略了，且与状态后缀并存', () => {
    const view = buildBarViews({
      config: { ...BASE_CONFIG, valueSource: 'history' },
      rows: [{}],
      slots: {
        [barFieldKey(0, BAR_SERIES_FIELD)]: { state: 'error' },
        [barFieldKey(0, BAR_VALUE_FIELD)]: { state: 'ok' },
      },
    })

    expect(view.series[0]?.legendName).toBe(
      `1# 线（${BAR_NOTES.error} · ${BAR_NOTES.ignoredLive}）`,
    )
  })
})

/** 验证数据陈旧与截断提示文本拼接。 */
describe('陈旧与触顶', () => {
  /** 验证陈旧与截断提示可同时出现。 */
  it('陈旧与「窗内还有更多点」各挂各的后缀，两条能同时出现', () => {
    const view = buildBarViews({
      config: { ...BASE_CONFIG, valueSource: 'history' },
      rows: [{ seriesPoints: [{ t: BASE, v: 1 }] }],
      slots: {
        [barFieldKey(0, BAR_SERIES_FIELD)]: {
          state: 'ok',
          isStale: true,
          isTruncated: true,
        },
      },
    })

    expect(view.series[0]?.note).toBe(
      `${BAR_NOTES.stale} · ${BAR_NOTES.truncated}`,
    )
  })

  /** 验证截断方向早晚侧分别对应不同提示文案。 */
  it('砍掉的是哪一头由取数侧带回来，早晚各说各的', () => {
    const sides = [
      { truncatedSide: 'early', note: BAR_NOTES.early },
      { truncatedSide: 'late', note: BAR_NOTES.late },
    ] as const

    for (const side of sides) {
      const view = buildBarViews({
        config: { ...BASE_CONFIG, valueSource: 'history' },
        rows: [{ seriesPoints: [{ t: BASE, v: 1 }] }],
        slots: {
          [barFieldKey(0, BAR_SERIES_FIELD)]: {
            state: 'ok',
            isTruncated: true,
            truncatedSide: side.truncatedSide,
          },
        },
      })

      expect(view.series[0]?.note).toBe(side.note)
    }
  })
})

/** 验证无槽位元信息时的设计态回退逻辑。 */
describe('设计态与独立挂载', () => {
  /** 验证缺少元信息时按是否存在读数判断是否渲染。 */
  it('没下发逐槽结论时按「有没有值」判档，有值就照画', () => {
    const view = buildBarViews({
      config: BASE_CONFIG,
      rows: [{ value: 30 }, {}],
      slots: undefined,
    })

    expect(view.series.map((series) => series.legendName)).toEqual(['1# 线'])
    expect(view.series[0]?.data).toEqual([30])
  })
})

/** 验证数值与占比文本格式化规则。 */
describe('数值文案', () => {
  /** 验证行级单位与小数位优先于全局配置。 */
  it('逐行的单位与小数位优先，缺了才用整块那一份', () => {
    const format = { unit: 'kW', precision: 2 }
    const row = {
      name: '',
      unit: 't',
      precision: 0,
      color: '',
      stack: '',
      plot: 'bar' as const,
      axis: 'left' as const,
    }

    expect(cellText(12.345, row, format)).toBe('12t')
    expect(
      cellText(12.345, { ...row, unit: '', precision: null }, format),
    ).toBe('12.35kW')
    expect(cellText(null, row, format)).toBe('')
  })

  /** 验证占比固定保留一位小数且空值输出空串。 */
  it('占比固定一位小数，算不出给空串', () => {
    expect(shareText(42.55)).toBe('42.6%')
    expect(shareText(null)).toBe('')
  })
})

/** 验证视图签名对数据与状态变化的敏感性。 */
describe('值签名', () => {
  /** 验证读数变化会导致签名改变且同值稳定。 */
  it('两档的签名不会互相撞车，读数一变它就变', () => {
    const one = signatureOf(liveView(BASE_CONFIG, [30, 10]))
    const two = signatureOf(liveView(BASE_CONFIG, [30, 11]))

    expect(one).not.toBe(two)
    expect(signatureOf(liveView(BASE_CONFIG, [30, 10]))).toBe(one)
  })

  /** 验证槽位状态变更会导致签名改变。 */
  it('状态变了签名也变：从等首帧到有数是两帧不同的画面', () => {
    const pending = signatureOf(liveView(BASE_CONFIG, [30], ['pending']))
    const ready = signatureOf(liveView(BASE_CONFIG, [30], ['ok']))

    expect(pending).not.toBe(ready)
  })
})

/** 验证空态判定与文案优先级规则。 */
describe('空态', () => {
  /** 验证仅当全部无数据时判定为空态。 */
  it('一格都画不出来才算空，接了一部分不算', () => {
    expect(emptyStateOf({}, liveView(BASE_CONFIG, [30, 10]))).toEqual({
      isEmpty: false,
      text: '',
    })
    expect(
      emptyStateOf({}, liveView(BASE_CONFIG, [30], ['pending'])).isEmpty,
    ).toBe(true)
  })

  /** 验证自定义非空文案覆盖默认空态文案。 */
  it('自定义文案压过两句缺省，一串空格不算配了', () => {
    const view = liveView(BASE_CONFIG, [30], ['error'])

    expect(emptyStateOf({ emptyText: '未接点位' }, view).text).toBe('未接点位')
    expect(emptyStateOf({ emptyText: '   ' }, view).text).toBe(BAR_EMPTY_TEXT)
  })

  /** 验证全部行被同步读取器拒绝时识别为历史不可用。 */
  it('每一行都被同步读取器退回来时另说一句：那不是现场没数据', () => {
    const view = historyView(
      BASE_CONFIG,
      [undefined, undefined],
      ['error', 'error'],
      [SYNC_REFUSAL, SYNC_REFUSAL],
    )

    expect(historyUnavailable(view)).toBe(true)
    expect(emptyStateOf({}, view).text).toBe(BAR_HISTORY_EMPTY_TEXT)
  })

  /** 验证历史不可用文案优先于自定义空态文案。 */
  it('这一句压过自定义文案：出厂就铺着缺省，排在它后面等于永远出不来', () => {
    const view = historyView(
      BASE_CONFIG,
      [undefined],
      ['error'],
      [SYNC_REFUSAL],
    )

    expect(emptyStateOf({ emptyText: BAR_EMPTY_TEXT }, view).text).toBe(
      BAR_HISTORY_EMPTY_TEXT,
    )
    expect(emptyStateOf({ emptyText: '自己写的一句' }, view).text).toBe(
      BAR_HISTORY_EMPTY_TEXT,
    )
  })

  /** 验证混有其他错误时不误判为历史不可用。 */
  it('取数真失败时不冒充公开屏那句：台账改名与网络断都不是「不提供历史数据」', () => {
    const view = historyView(
      BASE_CONFIG,
      [undefined, undefined],
      ['error', 'error'],
      ['台账里没有这一列', SYNC_REFUSAL],
    )

    expect(historyUnavailable(view)).toBe(false)
    expect(emptyStateOf({}, view).text).toBe(BAR_EMPTY_TEXT)
    expect(emptyStateOf({ emptyText: '未接点位' }, view).text).toBe('未接点位')
  })

  /** 验证历史空窗口不误判为历史不可用。 */
  it('历史档只是窗内没数时仍说通用那一句，不赖到公开屏上', () => {
    const view = historyView(BASE_CONFIG, [[], []], ['ok', 'ok'])

    expect(historyUnavailable(view)).toBe(false)
    expect(emptyStateOf({}, view).text).toBe(BAR_EMPTY_TEXT)
  })

  /** 验证空清单不误判为历史不可用。 */
  it('一行都没进来时不说公开屏那句：空清单不是「取不到历史」', () => {
    const view = historyView({ [BAR_ITEMS_KEY]: [] }, [])

    expect(historyUnavailable(view)).toBe(false)
    expect(emptyStateOf({}, view).text).toBe(BAR_EMPTY_TEXT)
  })
})

/** 验证读屏摘要文案生成规则。 */
describe('读屏摘要', () => {
  /** 验证摘要包含组数、类目数、末值及缺失项说明。 */
  it('报出末值与类目数，没读数的那几组也点名', () => {
    const view = liveView(BASE_CONFIG, [30, 10, 20], ['ok', 'ok', 'error'])
    const text = ariaSummaryOf({ precision: 0 }, view)

    expect(text).toContain('共 2 组、3 个类目')
    expect(text).toContain('1# 线 末值 30t')
    expect(text).toContain(`另有 1 组没有读数：3# 线（${BAR_NOTES.error}）`)
  })

  /** 验证无绑定行时摘要返回空字符串。 */
  it('一行都没配来源时给空串，免得图区被读成一个没名字的图形', () => {
    const bare = buildBarViews({ config: BASE_CONFIG, rows: [], slots: {} })

    expect(ariaSummaryOf({}, bare)).toBe('')
  })

  /** 验证无有效柱形时摘要提示不可显示状态。 */
  it('一格都画不出来时说清「一根柱都画不出来」', () => {
    const view = liveView(BASE_CONFIG, [30], ['error'])

    expect(ariaSummaryOf({}, view)).toContain('暂无可显示的柱形')
  })
})

/** 验证绑定面板行标题与行数派生逻辑。 */
describe('绑点面板那两份派生', () => {
  /** 验证同行的双子槽共享标题与原始联动值。 */
  it('每一行的两个子槽共用同一个标题，联动值给的是原名', () => {
    expect(barRowLabels({ [BAR_ITEMS_KEY]: [{ name: '甲' }, {}] })).toEqual({
      [barFieldKey(0, BAR_VALUE_FIELD)]: { title: '甲', id: '甲' },
      [barFieldKey(0, BAR_SERIES_FIELD)]: { title: '甲', id: '甲' },
      [barFieldKey(1, BAR_VALUE_FIELD)]: { title: '第 2 行', id: '' },
      [barFieldKey(1, BAR_SERIES_FIELD)]: { title: '第 2 行', id: '' },
    })
  })

  /** 验证无行配置时行数映射仍保留槽位键且值为零。 */
  it('一行都没有时也要给 0，别把槽键漏掉', () => {
    expect(barRowCounts({})).toEqual({ [BAR_SLOT_KEY]: 0 })
    expect(barRowCounts(BASE_CONFIG)).toEqual({ [BAR_SLOT_KEY]: 3 })
  })
})
