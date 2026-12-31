/**
 * @fileoverview 验证对比柱图 option 生成器的系列结构、堆叠、双轴、百分比、对称量程、横向布局、参考线、转义与缩放条布局契约。
 */
import { describe, expect, it } from 'vitest'

import {
  BAR_ITEMS_KEY,
  BAR_SERIES_FIELD,
  BAR_VALUE_FIELD,
  barFieldKey,
  buildBarViews,
  type BarChartView,
} from '../../../src/modules/bar-chart/bars'
import {
  buildBarOption,
  pickedBarValue,
  refHostIndex,
  symmetricBound,
} from '../../../src/modules/bar-chart/option'
import { bottomBand } from '../../../src/shared/chart/chartKit'
import type { ChartTheme } from '../../../src/shared/chart/theme'

const HOUR = 3_600_000 // 单小时毫秒数
const BASE = new Date(2026, 2, 4, 9, 0, 0).getTime() // 基准本地时间戳

// 测试用主题色表
const THEME: ChartTheme = {
  palette: ['tone-a', 'tone-b', 'tone-c'],
  text: 'tone-text',
  textMuted: 'tone-muted',
  axisLine: 'tone-axis',
  splitLine: 'tone-split',
  accent: 'tone-accent',
  idle: 'tone-idle',
  tooltipBg: 'tone-bg',
  tooltipBorder: 'tone-border',
}

const VARS: Record<string, string> = { '--brand': 'tone-brand' } // 测试用 CSS 变量映射

/**
 * 解析测试用 CSS 变量名称。
 * @param name CSS 变量名
 */
function resolve(name: string): string {
  return VARS[name] ?? ''
}

/**
 * 将未知值安全收窄为普通对象记录。
 * @param value 待转换的未知值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值安全收窄为数组。
 * @param value 待转换的未知值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 调用未知类型的格式化回调并返回字符串结果。
 * @param raw 待调用的回调值
 * @param params 传入回调的参数
 */
function call(raw: unknown, params: unknown): string {
  return typeof raw === 'function'
    ? String((raw as (input: unknown) => unknown)(params))
    : ''
}

// 示例三组数据配置
const THREE = [
  { name: '1# 线', unit: 't' },
  { name: '2# 线', unit: 't' },
  { name: '3# 线', unit: 't' },
]

const BASE_CONFIG = { [BAR_ITEMS_KEY]: THREE, precision: 0 } // 基础测试配置

/**
 * 构造实时模式对比柱图视图模型。
 * @param config 模块配置
 * @param numbers 各行实时读数
 * @param states 各行槽位状态
 */
function liveView(
  config: Record<string, unknown>,
  numbers: readonly unknown[],
  states: readonly ('ok' | 'pending' | 'error')[] = [],
): BarChartView {
  const slots: Record<string, { state: 'ok' | 'pending' | 'error' }> = {}
  numbers.forEach((_, index) => {
    slots[barFieldKey(index, BAR_VALUE_FIELD)] = {
      state: states[index] ?? 'ok',
    }
  })
  return buildBarViews({
    config,
    rows: numbers.map((value) => ({ [BAR_VALUE_FIELD]: value })),
    slots,
  })
}

/**
 * 构造历史模式对比柱图视图模型。
 * @param config 模块配置
 * @param rows 各行时间序列点数组
 */
function historyView(
  config: Record<string, unknown>,
  rows: readonly (readonly { t: number; v: unknown }[])[],
): BarChartView {
  const slots: Record<string, { state: 'ok' }> = {}
  rows.forEach((_, index) => {
    slots[barFieldKey(index, BAR_SERIES_FIELD)] = { state: 'ok' }
  })
  return buildBarViews({
    config: { ...config, valueSource: 'history' },
    rows: rows.map((points) => ({ [`${BAR_SERIES_FIELD}Points`]: points })),
    slots,
  })
}

/**
 * 构建对比柱图配置对象并收窄为记录类型。
 * @param config 模块配置
 * @param view 视图模型
 */
function optionOf(
  config: Record<string, unknown>,
  view: BarChartView,
): Record<string, unknown> {
  return asRecord(buildBarOption(config, view, THEME, resolve))
}

/**
 * 获取配置对象中指定索引的系列定义。
 * @param option 图表配置对象
 * @param at 系列索引
 */
function seriesAt(
  option: Record<string, unknown>,
  at: number,
): Record<string, unknown> {
  return asRecord(asArray(option.series)[at])
}

/** 验证系列类型、峰形选项、图例匹配与颜色规则。 */
describe('系列', () => {
  /** 验证峰形系列保留读数位置、联动值与零基线约束。 */
  it('峰形保留工段读数、稀疏位置与联动，并以零为基线', () => {
    const config = { ...BASE_CONFIG, barShape: 'peak', yScale: true }
    const view = liveView(config, [30, 10, 20])
    const option = optionOf(config, view)

    expect(seriesAt(option, 1)).toMatchObject({
      type: 'pictorialBar',
      clip: true,
      name: '2# 线',
      data: [null, 10, null],
    })
    expect(seriesAt(option, 1).stack).toBeUndefined()
    expect(asRecord(asArray(option.yAxis)[0]).scale).toBe(false)
    expect(pickedBarValue(view, { seriesIndex: 1, dataIndex: 1 })).toBe('2# 线')
  })

  /**
   * 验证仅峰形所在的数值轴关闭缩放以保留零线。
   * @param peakAxis 峰形系列挂载的轴方向
   */
  it.each(['left', 'right'])('只在峰形所在的 %s 轴保留零线', (peakAxis) => {
    const config = {
      ...BASE_CONFIG,
      barShape: 'peak',
      yScale: true,
      [BAR_ITEMS_KEY]: [
        { name: '产量', plot: 'bar', axis: peakAxis },
        {
          name: '温度',
          plot: 'line',
          axis: peakAxis === 'left' ? 'right' : 'left',
        },
      ],
    }
    const option = optionOf(config, liveView(config, [30, 96]))

    expect(asArray(option.yAxis).map((axis) => asRecord(axis).scale)).toEqual(
      peakAxis === 'left' ? [false, true] : [true, false],
    )
  })

  /** 验证峰形仅在实时纵向并排柱系列下生效。 */
  it('峰形选项只用于实时纵向并排的柱系列', () => {
    const peak = { ...BASE_CONFIG, barShape: 'peak' }
    for (const chartStyle of [
      'horizontal',
      'stacked',
      'percent',
      'diverging',
    ]) {
      const config = { ...peak, chartStyle }
      expect(
        seriesAt(optionOf(config, liveView(config, [30, 10, 20])), 0).type,
      ).toBe('bar')
    }
    const historical = historyView(peak, [[{ t: BASE, v: 30 }], [], []])
    expect(seriesAt(optionOf(peak, historical), 0).type).toBe('bar')
    const mixed = {
      ...peak,
      [BAR_ITEMS_KEY]: [{ name: '1# 线', plot: 'line' }],
    }
    expect(seriesAt(optionOf(mixed, liveView(mixed, [30])), 0).type).toBe(
      'line',
    )
  })

  /** 验证非就绪行仍进入系列列表且数据为空。 */
  it('非 ok 的行照常进 series、data 给空数组，名字由 series.name 带着', () => {
    const view = liveView(BASE_CONFIG, [30, 10, 20], ['ok', 'pending', 'error'])
    const option = optionOf(BASE_CONFIG, view)

    expect(asArray(option.series)).toHaveLength(3)
    expect(seriesAt(option, 1).name).toBe('2# 线（等待读数）')
    expect(seriesAt(option, 1).data).toEqual([])
    expect(seriesAt(option, 2).data).toEqual([])
  })

  /** 验证每项图例名称均能匹配对应系列名。 */
  it('图例上每一个名字都等于某条 series.name，否则那一条根本不会被创建', () => {
    const config = { ...BASE_CONFIG, showLegend: true }
    const view = liveView(config, [30, 10, 20], ['ok', 'pending', 'error'])
    const option = optionOf(config, view)
    const names = asArray(option.series).map((item) => asRecord(item).name)

    for (const entry of asArray(asRecord(option.legend).data)) {
      expect(names).toContain(asRecord(entry).name)
    }
  })

  /** 验证等待与失败状态图例及文字置灰策略。 */
  it('画不出东西的那几条图例置灰，取不到的那一条文字也置灰', () => {
    const config = { ...BASE_CONFIG, showLegend: true }
    const view = liveView(config, [30, 10, 20], ['ok', 'pending', 'error'])
    const data = asArray(asRecord(optionOf(config, view).legend).data).map(
      (item) => asRecord(item),
    )

    expect(data.map((item) => asRecord(item.textStyle).color)).toEqual([
      'tone-text',
      'tone-text',
      'tone-muted',
    ])
    expect(data.map((item) => asRecord(item.itemStyle).color)).toEqual([
      'tone-a',
      'tone-muted',
      'tone-muted',
    ])
  })

  /** 验证行级自定义颜色优先于色板顺序取色。 */
  it('逐行固定色压过色板，没填的按文档序取色板', () => {
    const config = {
      [BAR_ITEMS_KEY]: [{ name: '甲' }, { name: '乙', color: 'var(--brand)' }],
    }
    const option = optionOf(config, liveView(config, [1, 2]))

    expect(asRecord(seriesAt(option, 0).itemStyle).color).toBe('tone-a')
    expect(asRecord(seriesAt(option, 1).itemStyle).color).toBe('tone-brand')
  })

  /** 验证前序行失效不影响后续行色板槽位。 */
  it('前面一行断了，后面那几行的颜色不跟着挪一格', () => {
    const config = { ...BASE_CONFIG, showLegend: true }
    const view = liveView(config, [1, 2, 3], ['error', 'ok', 'ok'])
    const option = optionOf(config, view)

    expect(asRecord(seriesAt(option, 1).itemStyle).color).toBe('tone-b')
    expect(asRecord(seriesAt(option, 2).itemStyle).color).toBe('tone-c')
  })

  /** 验证缺少弱化色时省略颜色键而非输出空串。 */
  it('主题取不到弱化色时省掉那个键，不写空串——空串会被画成透明', () => {
    const config = { ...BASE_CONFIG, showLegend: true }
    const bare: ChartTheme = { ...THEME, textMuted: '' }
    const view = liveView(config, [1], ['error'])
    const legend = asRecord(
      asRecord(buildBarOption(config, view, bare, resolve)).legend,
    )
    const first = asRecord(asArray(legend.data)[0])

    expect(Object.keys(asRecord(first.textStyle))).not.toContain('color')
    expect(Object.keys(asRecord(first.itemStyle))).not.toContain('color')
  })
})

/** 验证实时与历史模式下的堆叠分组规则。 */
describe('堆叠', () => {
  /** 验证实时模式所有柱系列共用同一堆叠组。 */
  it('实时档所有柱共用一个堆位，否则每根柱缩到 1/N 宽还偏在自己那一格里', () => {
    const option = optionOf(BASE_CONFIG, liveView(BASE_CONFIG, [1, 2]))

    expect(seriesAt(option, 0).stack).toBe(seriesAt(option, 1).stack)
    expect(typeof seriesAt(option, 0).stack).toBe('string')
  })

  /** 验证历史并排档仅显式分组的行输出堆叠键。 */
  it('历史并排档只有写了分组名的那几行才堆，留空的不写这个键', () => {
    const config = {
      [BAR_ITEMS_KEY]: [{ name: '甲', stack: 'A' }, { name: '乙' }],
      valueSource: 'history',
    }
    const view = historyView(config, [[{ t: BASE, v: 1 }], [{ t: BASE, v: 2 }]])
    const option = optionOf(config, view)

    expect(seriesAt(option, 0).stack).toBe('A')
    expect(Object.keys(seriesAt(option, 1))).not.toContain('stack')
  })

  /** 验证堆叠档中留空分组的行归入默认堆叠组。 */
  it('堆叠档里没写分组名的那几行落到同一个默认堆位上', () => {
    const config = {
      [BAR_ITEMS_KEY]: [{ name: '甲' }, { name: '乙' }],
      chartStyle: 'stacked',
      valueSource: 'history',
    }
    const view = historyView(config, [[{ t: BASE, v: 1 }], [{ t: BASE, v: 2 }]])
    const option = optionOf(config, view)

    expect(seriesAt(option, 0).stack).toBe(seriesAt(option, 1).stack)
  })

  /** 验证折线系列在堆叠模式下不参与堆叠。 */
  it('折线行永远不堆：把达标率加到产量上去，那条线不对应任何真实的量', () => {
    const config = {
      [BAR_ITEMS_KEY]: [
        { name: '产量', stack: 'A' },
        { name: '达标率', stack: 'A', plot: 'line' },
      ],
      chartStyle: 'stacked',
      valueSource: 'history',
    }
    const view = historyView(config, [[{ t: BASE, v: 1 }], [{ t: BASE, v: 2 }]])
    const option = optionOf(config, view)

    expect(seriesAt(option, 0).stack).toBe('A')
    expect(seriesAt(option, 1).type).toBe('line')
    expect(Object.keys(seriesAt(option, 1))).not.toContain('stack')
  })
})

/** 验证双数值轴按右轴配置按需创建。 */
describe('双轴', () => {
  /** 验证无右轴行时仅输出单条值轴。 */
  it('一行都没挂右轴时只出一条值轴', () => {
    const option = optionOf(BASE_CONFIG, liveView(BASE_CONFIG, [1]))

    expect(asArray(option.yAxis)).toHaveLength(1)
    expect(seriesAt(option, 0).yAxisIndex).toBe(0)
  })

  /** 验证存在右轴行时增加第二值轴且隐藏其分隔线。 */
  it('有一行挂右轴就多出第二条值轴，且第二条不再画分隔线', () => {
    const config = {
      [BAR_ITEMS_KEY]: [
        { name: '产量' },
        { name: '达标率', axis: 'right', plot: 'line' },
      ],
    }
    const option = optionOf(config, liveView(config, [1, 2]))

    expect(asArray(option.yAxis)).toHaveLength(2)
    expect(seriesAt(option, 1).yAxisIndex).toBe(1)
    expect(asRecord(asRecord(asArray(option.yAxis)[1]).splitLine).show).toBe(
      false,
    )
  })
})

/** 验证百分比模式的量程、参考线与图例交互限制。 */
describe('百分比档', () => {
  /** 验证柱系列使用占比数据且值轴固定零到一百。 */
  it('画的是取值层算好的占比，值轴量程钉死 0–100', () => {
    const config = { ...BASE_CONFIG, chartStyle: 'percent' }
    const view = historyView(config, [
      [{ t: BASE, v: 30 }],
      [{ t: BASE, v: 10 }],
    ])
    const option = optionOf(config, view)

    expect(seriesAt(option, 0).data).toEqual([75])
    expect(seriesAt(option, 1).data).toEqual([25])
    expect(asRecord(asArray(option.yAxis)[0]).min).toBe(0)
    expect(asRecord(asArray(option.yAxis)[0]).max).toBe(100)
  })

  /** 验证折线保留原读数且纯折线右轴不锁定百分比量程。 */
  it('折线行照画读数，只挂折线的右轴不钉占比量程', () => {
    const config = {
      [BAR_ITEMS_KEY]: [
        { name: 'A' },
        { name: 'B' },
        { name: '达标率', plot: 'line', axis: 'right' },
      ],
      precision: 0,
      chartStyle: 'percent',
    }
    const view = historyView(config, [
      [{ t: BASE, v: 300 }],
      [{ t: BASE, v: 100 }],
      [{ t: BASE, v: 120 }],
    ])
    const option = optionOf(config, view)
    const right = asRecord(asArray(option.yAxis)[1])

    expect(seriesAt(option, 0).data).toEqual([75])
    expect(seriesAt(option, 2).data).toEqual([120])
    expect(right.max).toBeUndefined()
  })

  /** 验证全缺失列在占比数据中保持空值。 */
  it('一整列全缺时那一列留空，而不是一排 0%', () => {
    const config = { ...BASE_CONFIG, chartStyle: 'percent' }
    const view = historyView(config, [
      [
        { t: BASE, v: 30 },
        { t: BASE + HOUR, v: null },
      ],
      [
        { t: BASE, v: 10 },
        { t: BASE + HOUR, v: null },
      ],
    ])
    const option = optionOf(config, view)

    expect(seriesAt(option, 0).data).toEqual([75, null])
  })

  /** 验证百分比模式不生成参考线。 */
  it('不画参考线：阈值写的是原始单位，摆在占比轴上落在一个与谁都无关的高度', () => {
    const config = {
      ...BASE_CONFIG,
      chartStyle: 'percent',
      refLines: [{ value: 500, label: '目标' }],
    }
    const option = optionOf(config, liveView(config, [30, 10]))

    expect(Object.keys(seriesAt(option, 0))).not.toContain('markLine')
  })

  /** 验证百分比模式禁用图例点击切换。 */
  it('图例不许点：点掉一条剩下的加起来不再是 100%，而屏上的数字一个都没变', () => {
    const config = {
      ...BASE_CONFIG,
      chartStyle: 'percent',
      showLegend: true,
    }
    const option = optionOf(config, liveView(config, [30, 10]))

    expect(asRecord(option.legend).selectedMode).toBe(false)
  })

  /** 验证非百分比模式不写入禁用图例点击键。 */
  it('别的档图例照常可点，不写这个键', () => {
    const config = { ...BASE_CONFIG, showLegend: true }
    const option = optionOf(config, liveView(config, [30, 10]))

    expect(Object.keys(asRecord(option.legend))).not.toContain('selectedMode')
  })
})

/** 验证正负对称模式的对称量程与负值标签定位。 */
describe('正负对称档', () => {
  /** 验证对称量程取最大绝对值且负值标签位于下方。 */
  it('量程按最大绝对值向两侧铺开，负值照实向下画', () => {
    const config = {
      ...BASE_CONFIG,
      chartStyle: 'diverging',
      showValueLabel: true,
    }
    const view = liveView(config, [-40, 120])
    const option = optionOf(config, view)
    const axis = asRecord(asArray(option.yAxis)[0])

    expect(symmetricBound(view)).toBe(120)
    expect(axis.min).toBe(-120)
    expect(axis.max).toBe(120)
    expect(seriesAt(option, 0).data).toEqual([
      { value: -40, label: { position: 'bottom' } },
      null,
    ])
  })

  /** 验证无有效读数时不输出固定对称边界。 */
  it('一格读数都没有时不写量程，免得钉死一个 0 到 0 的轴', () => {
    const config = { ...BASE_CONFIG, chartStyle: 'diverging' }
    const view = liveView(config, [1], ['error'])

    expect(symmetricBound(view)).toBeUndefined()
    expect(
      Object.keys(asRecord(asArray(optionOf(config, view).yAxis)[0])),
    ).toContain('min')
  })
})

/** 验证横向条形图的坐标轴互换、参考线与负值标签位置。 */
describe('横向条形档', () => {
  /** 验证横向布局将类目轴置为反序纵轴且值轴置为横轴。 */
  it('类目轴转到 Y 并反序，值轴转到 X', () => {
    const config = { ...BASE_CONFIG, chartStyle: 'horizontal' }
    const option = optionOf(config, liveView(config, [30, 10]))
    const category = asRecord(asArray(option.yAxis)[0])

    expect(category.type).toBe('category')
    expect(category.inverse).toBe(true)
    expect(asRecord(asArray(option.xAxis)[0]).type).toBe('value')
    expect(seriesAt(option, 0).xAxisIndex).toBe(0)
  })

  /** 验证参考线绑定到当前布局的值轴。 */
  it('参考线绑到值那一根轴上，绑错就横竖倒置', () => {
    const refs = [{ value: 50, label: '目标' }]
    const upright = optionOf(
      { ...BASE_CONFIG, refLines: refs },
      liveView(BASE_CONFIG, [30]),
    )
    const sideways = optionOf(
      { ...BASE_CONFIG, chartStyle: 'horizontal', refLines: refs },
      liveView(BASE_CONFIG, [30]),
    )
    /**
     * 读取首个参考线配置项对象。
     * @param option 图表配置对象
     */
    const first = (option: Record<string, unknown>): Record<string, unknown> =>
      asRecord(asArray(asRecord(seriesAt(option, 0).markLine).data)[0])

    expect(Object.keys(first(upright))).toContain('yAxis')
    expect(Object.keys(first(sideways))).toContain('xAxis')
  })

  /** 验证横向布局负值标签位于条形左侧。 */
  it('负值的标签翻到条的左边，不压在 0 线右侧', () => {
    const config = {
      ...BASE_CONFIG,
      chartStyle: 'horizontal',
      showValueLabel: true,
    }
    const option = optionOf(config, liveView(config, [-40]))

    expect(asArray(seriesAt(option, 0).data)[0]).toEqual({
      value: -40,
      label: { position: 'left' },
    })
  })
})

/** 验证参考线挂载宿主、轴范围扩展与颜色解析。 */
describe('参考线', () => {
  /** 验证参考线优先挂载到左轴可见系列。 */
  it('只挂在一条系列上，优先挑左轴的那一条', () => {
    const config = {
      [BAR_ITEMS_KEY]: [{ name: '达标率', axis: 'right' }, { name: '产量' }],
      refLines: [{ value: 50 }],
    }
    const view = liveView(config, [30, 10])
    const option = optionOf(config, view)

    expect(refHostIndex(view)).toBe(1)
    expect(Object.keys(seriesAt(option, 0))).not.toContain('markLine')
    expect(Object.keys(seriesAt(option, 1))).toContain('markLine')
  })

  /** 验证参考值计入对应值轴的最大范围。 */
  it('参考值并进值轴的范围；横向档并进的是横轴', () => {
    const config = { ...BASE_CONFIG, refLines: [{ value: 500 }] }
    const option = optionOf(config, liveView(config, [300, 100]))
    const flat = { ...config, chartStyle: 'horizontal' }
    const sideways = optionOf(flat, liveView(flat, [300, 100]))

    expect(asRecord(asArray(option.yAxis)[0]).dataMax).toBe(500)
    expect(asRecord(asArray(sideways.xAxis)[0]).dataMax).toBe(500)
  })

  /** 验证百分比模式忽略参考线对轴范围的影响。 */
  it('百分比档不画参考线，也不把它并进量程', () => {
    const config = {
      ...BASE_CONFIG,
      chartStyle: 'percent',
      refLines: [{ value: 500 }],
    }
    const option = optionOf(config, liveView(config, [300, 100]))

    expect(asRecord(asArray(option.yAxis)[0]).dataMax).toBeUndefined()
  })

  /** 验证无有效系列时不挂载参考线。 */
  it('一条都画不出来时谁也不挂，不给一条空系列硬塞参考线', () => {
    const config = { ...BASE_CONFIG, refLines: [{ value: 50 }] }
    const view = liveView(config, [1], ['error'])

    expect(refHostIndex(view)).toBe(-1)
    expect(Object.keys(seriesAt(optionOf(config, view), 0))).not.toContain(
      'markLine',
    )
  })

  /** 验证缺少有效数值的参考线配置被跳过。 */
  it('参考值填不出数的那几行整行跳过，不画一条落在 0 上的线', () => {
    const config = {
      ...BASE_CONFIG,
      refLines: [{ label: '没填值' }, { value: '80', color: 'var(--brand)' }],
    }
    const option = optionOf(config, liveView(config, [30]))
    const data = asArray(asRecord(seriesAt(option, 0).markLine).data)

    expect(data).toHaveLength(1)
    expect(asRecord(data[0]).yAxis).toBe(80)
  })

  /** 验证参考线线条与文字颜色均经过变量解析。 */
  it('参考线的颜色也过一遍解析：线与文字都不许把变量名交给 canvas', () => {
    const config = {
      ...BASE_CONFIG,
      refLines: [{ value: 80, label: '目标', color: 'var(--brand)' }],
    }
    const item = asRecord(
      asArray(
        asRecord(seriesAt(optionOf(config, liveView(config, [30])), 0).markLine)
          .data,
      )[0],
    )

    expect(asRecord(item.lineStyle).color).toBe('tone-brand')
    expect(asRecord(item.label).color).toBe('tone-brand')
  })

  /** 验证未配置参考线时不输出 markLine 键。 */
  it('一条参考线都没配时不写 markLine 这个键', () => {
    const option = optionOf(BASE_CONFIG, liveView(BASE_CONFIG, [30]))

    expect(Object.keys(seriesAt(option, 0))).not.toContain('markLine')
  })
})

/** 验证柱面标签与提示框各自的格式及转义契约。 */
describe('两处相反的转义口径', () => {
  /** 验证柱面标签输出原始读数并在关闭时仅输出 show:false。 */
  it('柱面标签走 canvas，原样写读数；关掉标签时只留一个 show:false', () => {
    const config = { ...BASE_CONFIG, showValueLabel: true }
    const option = optionOf(config, liveView(config, [30]))
    const label = asRecord(seriesAt(option, 0).label)

    expect(call(label.formatter, { value: 30 })).toBe('30t')
    expect(call(label.formatter, { value: null })).toBe('')

    const off = optionOf(
      { ...config, showValueLabel: false },
      liveView(config, [30]),
    )

    expect(asRecord(seriesAt(off, 0).label)).toEqual({ show: false })
  })

  /** 验证未配置开关时默认关闭柱面标签。 */
  it('省略 showValueLabel 时遵循 manifest 默认关闭柱面标签', () => {
    const label = asRecord(
      seriesAt(optionOf(BASE_CONFIG, liveView(BASE_CONFIG, [30])), 0).label,
    )

    expect(label).toEqual({ show: false })
  })

  /** 验证标签颜色支持解析 CSS 变量。 */
  it('标签色写 var(--x) 时解析成实际色值：canvas 不认变量名，原样丢进去静默丢色', () => {
    const config = {
      ...BASE_CONFIG,
      showValueLabel: true,
      labelColor: 'var(--brand)',
    }
    const label = asRecord(
      seriesAt(optionOf(config, liveView(config, [30])), 0).label,
    )

    expect(label.color).toBe('tone-brand')
  })

  /** 验证变量无法解析时标签颜色回退主题弱化色。 */
  it('取不到那个变量时退回主题弱化色，不把「var(--x)」原样交给 canvas', () => {
    const config = {
      ...BASE_CONFIG,
      showValueLabel: true,
      labelColor: 'var(--nope)',
    }
    const label = asRecord(
      seriesAt(optionOf(config, liveView(config, [30])), 0).label,
    )

    expect(label.color).toBe('tone-muted')
  })

  /** 验证百分比模式柱面标签格式化为百分比文本。 */
  it('百分比档的标签写的是百分号，不是原始读数', () => {
    const config = {
      ...BASE_CONFIG,
      chartStyle: 'percent',
      showValueLabel: true,
    }
    const option = optionOf(config, liveView(config, [30, 10]))

    expect(
      call(asRecord(seriesAt(option, 0).label).formatter, { value: 75 }),
    ).toBe('75%')
  })

  /** 验证提示框内容对名称、类目与单位执行 HTML 转义。 */
  it('提示框的返回值被原样 innerHTML，名字与单位逐段转义', () => {
    const config = {
      [BAR_ITEMS_KEY]: [{ name: '<b>甲', unit: ' & 备用' }],
      precision: 0,
    }
    const option = optionOf(config, liveView(config, [12]))

    expect(
      call(asRecord(option.tooltip).formatter, [
        { seriesIndex: 0, dataIndex: 0, axisValueLabel: '<i>09:00' },
      ]),
    ).toBe('&lt;i&gt;09:00<br/>&lt;b&gt;甲 12 &amp; 备用')
  })

  /** 验证历史档提示框对缺失采样显示占位横线。 */
  it('历史档提示框把没采到的那一格写成「—」，不留一行空白', () => {
    const view = historyView(BASE_CONFIG, [
      [
        { t: BASE, v: 30 },
        { t: BASE + HOUR, v: 40 },
      ],
      [{ t: BASE + HOUR, v: 10 }],
    ])
    const option = optionOf(BASE_CONFIG, view)

    expect(
      call(asRecord(option.tooltip).formatter, [
        { seriesIndex: 0, dataIndex: 0, axisValueLabel: '09:00' },
        { seriesIndex: 1, dataIndex: 0, axisValueLabel: '09:00' },
      ]),
    ).toBe('09:00<br/>1# 线 30t<br/>2# 线 —')
  })

  /** 验证实时档提示框仅展示当前悬停行读数。 */
  it('实时档提示框只列悬停那一行', () => {
    const view = liveView(BASE_CONFIG, [30, 10, 20])
    const option = optionOf(BASE_CONFIG, view)

    expect(
      call(asRecord(option.tooltip).formatter, [
        { seriesIndex: 0, dataIndex: 1, axisValueLabel: '2# 线' },
        { seriesIndex: 1, dataIndex: 1, axisValueLabel: '2# 线' },
        { seriesIndex: 2, dataIndex: 1, axisValueLabel: '2# 线' },
      ]),
    ).toBe('2# 线<br/>2# 线 10t')
  })

  /** 验证百分比档提示框同时显示原始值与占比。 */
  it('百分比档的提示框同时给原值与占比', () => {
    const config = { ...BASE_CONFIG, chartStyle: 'percent' }
    const option = optionOf(config, liveView(config, [30, 10]))

    expect(
      call(asRecord(option.tooltip).formatter, [
        { seriesIndex: 0, dataIndex: 0, axisValueLabel: '' },
      ]),
    ).toBe('1# 线 30t · 75%')
  })

  /** 验证提示框忽略无效参数并返回空串兜底。 */
  it('认不出的那一条参数整条跳过；一条都认不出就给空串', () => {
    const option = optionOf(BASE_CONFIG, liveView(BASE_CONFIG, [30]))

    expect(call(asRecord(option.tooltip).formatter, [{ seriesIndex: 9 }])).toBe(
      '',
    )
    expect(call(asRecord(option.tooltip).formatter, 'nope')).toBe('')
  })

  /** 验证关闭提示框时仅输出 show:false。 */
  it('关掉提示框就只留一个 show:false，不留半份样式', () => {
    expect(
      optionOf(
        { ...BASE_CONFIG, showTooltip: false },
        liveView(BASE_CONFIG, [1]),
      ).tooltip,
    ).toEqual({ show: false })
  })
})

/** 验证柱宽限制、渐变填充与折线外观配置。 */
describe('柱体外观', () => {
  /** 验证柱宽缺省时省略配置且超界值被钳制。 */
  it('柱宽留空时不写这个键，填了钳到区间里', () => {
    const bare = optionOf(BASE_CONFIG, liveView(BASE_CONFIG, [1]))
    const wide = optionOf(
      { ...BASE_CONFIG, barWidth: 9_999 },
      liveView(BASE_CONFIG, [1]),
    )

    expect(Object.keys(seriesAt(bare, 0))).not.toContain('barMaxWidth')
    expect(seriesAt(wide, 0).barMaxWidth).toBe(200)
  })

  /** 验证纵向与横向柱图渐变方向及透明端位置。 */
  it('开了渐变：竖柱透的那一头在上，横条透的那一头在右', () => {
    const hexed = { [BAR_ITEMS_KEY]: [{ name: '甲', color: '#3366cc' }] }
    const config = { ...hexed, barGradient: true, barTopAlpha: 0.4 }
    /**
     * 读取指定覆盖配置下的柱体填充对象。
     * @param extra 附加配置覆盖项
     */
    const fill = (extra: Record<string, unknown>): Record<string, unknown> =>
      asRecord(
        asRecord(
          seriesAt(optionOf({ ...config, ...extra }, liveView(config, [1])), 0)
            .itemStyle,
        ).color,
      )
    const upright = fill({})
    const sideways = fill({ chartStyle: 'horizontal' })

    expect(upright.y2).toBe(1)
    expect(
      asArray(upright.colorStops).map((stop) => asRecord(stop).color),
    ).toEqual(['rgba(51, 102, 204, 0.4)', '#3366cc'])
    expect(sideways.x2).toBe(1)
    expect(
      asArray(sideways.colorStops).map((stop) => asRecord(stop).color),
    ).toEqual(['#3366cc', 'rgba(51, 102, 204, 0.4)'])
  })

  /** 验证主色无法派生透明度时回退纯色填充。 */
  it('主色解析不出透明度时退回纯色，不画一块两端同色的假渐变', () => {
    const config = { ...BASE_CONFIG, barGradient: true }
    const option = optionOf(config, liveView(config, [1]))

    expect(asRecord(seriesAt(option, 0).itemStyle).color).toBe('tone-a')
  })

  /** 验证配置渐变末端色时直接使用解析结果。 */
  it('填了渐变末端色就用它，不再从主色派生', () => {
    const config = {
      ...BASE_CONFIG,
      barGradient: true,
      barGradientTo: 'var(--brand)',
    }
    const fill = asRecord(
      asRecord(seriesAt(optionOf(config, liveView(config, [1])), 0).itemStyle)
        .color,
    )

    expect(
      asArray(fill.colorStops).map((stop) => asRecord(stop).color),
    ).toEqual(['tone-brand', 'tone-a'])
  })

  /** 验证关闭渐变时直接输出纯色字符串。 */
  it('关着渐变时填充就是那一个色串，不套一层渐变对象', () => {
    const option = optionOf(BASE_CONFIG, liveView(BASE_CONFIG, [1]))

    expect(asRecord(seriesAt(option, 0).itemStyle).color).toBe('tone-a')
  })

  /** 验证折线系列仅设置线色与点色。 */
  it('折线行不吃柱体那一套：只给线色与点色，不写圆角', () => {
    const config = { [BAR_ITEMS_KEY]: [{ name: '达标率', plot: 'line' }] }
    const option = optionOf(config, liveView(config, [1]))

    expect(seriesAt(option, 0).type).toBe('line')
    expect(asRecord(seriesAt(option, 0).lineStyle).color).toBe('tone-a')
    expect(Object.keys(asRecord(seriesAt(option, 0).itemStyle))).toEqual([
      'color',
    ])
  })
})

/** 验证坐标轴标签、刻度格式与缩放条布局。 */
describe('轴与缩放', () => {
  /** 验证类目标签间隔支持自动、全显与固定间隔。 */
  it('类目标签间隔留空自动、填 0 全显、填 n 每隔 n 个', () => {
    const auto = optionOf(BASE_CONFIG, liveView(BASE_CONFIG, [1]))
    const all = optionOf(
      { ...BASE_CONFIG, xLabelInterval: '0' },
      liveView(BASE_CONFIG, [1]),
    )
    const every = optionOf(
      { ...BASE_CONFIG, xLabelInterval: '3' },
      liveView(BASE_CONFIG, [1]),
    )
    /**
     * 读取横轴标签的间隔配置值。
     * @param option 图表配置对象
     */
    const at = (option: Record<string, unknown>): unknown =>
      asRecord(asRecord(asArray(option.xAxis)[0]).axisLabel).interval

    expect(at(auto)).toBe('auto')
    expect(at(all)).toBe(0)
    expect(at(every)).toBe(3)
  })

  /** 验证纵横布局下坐标轴名称位置正确。 */
  it('轴名跟着几何走：横向档 X 是值轴、Y 是类目轴', () => {
    const config = { ...BASE_CONFIG, xAxisName: '时间', yAxisName: '产量' }
    const upright = optionOf(config, liveView(config, [1]))
    const sideways = optionOf(
      { ...config, chartStyle: 'horizontal' },
      liveView(config, [1]),
    )

    expect(asRecord(asArray(upright.xAxis)[0]).name).toBe('时间')
    expect(asRecord(asArray(upright.yAxis)[0]).name).toBe('产量')
    expect(asRecord(asArray(sideways.yAxis)[0]).name).toBe('产量')
    expect(asRecord(asArray(sideways.xAxis)[0]).name).toBe('时间')
  })

  /** 验证值轴刻度仅使用全局单位与精度口径。 */
  it('值轴刻度只用整块那一份口径，不带任何一行自己的单位', () => {
    const config = {
      [BAR_ITEMS_KEY]: [{ name: '甲', unit: 't' }],
      unit: 'kW',
      precision: 0,
    }
    const option = optionOf(config, liveView(config, [1]))

    expect(
      call(
        asRecord(asRecord(asArray(option.yAxis)[0]).axisLabel).formatter,
        12.6,
      ),
    ).toBe('13kW')
  })

  /** 验证百分比模式值轴刻度使用百分号格式。 */
  it('百分比档的值轴刻度写百分号，不带整块那一档的单位', () => {
    const config = { ...BASE_CONFIG, chartStyle: 'percent', unit: 'kW' }
    const option = optionOf(config, liveView(config, [30, 10]))

    expect(
      call(
        asRecord(asRecord(asArray(option.yAxis)[0]).axisLabel).formatter,
        25,
      ),
    ).toBe('25%')
  })

  /** 验证缩放条按配置开关生成并随方向旋转。 */
  it('开了缩放条才写 dataZoom，横向档滑块跟着转成竖的', () => {
    const bare = optionOf(BASE_CONFIG, liveView(BASE_CONFIG, [1]))
    const zoomed = optionOf(
      { ...BASE_CONFIG, showDataZoom: true },
      liveView(BASE_CONFIG, [1]),
    )
    const sideways = optionOf(
      { ...BASE_CONFIG, showDataZoom: true, chartStyle: 'horizontal' },
      liveView(BASE_CONFIG, [1]),
    )

    expect(Object.keys(bare)).not.toContain('dataZoom')
    expect(asRecord(asArray(zoomed.dataZoom)[0]).orient).toBe('horizontal')
    expect(asRecord(asArray(sideways.dataZoom)[0]).orient).toBe('vertical')
  })

  /** 验证底部滑块与绘图区边距共用底部带计算结果。 */
  it('滑块摞在图例之上，绘图区把两条带子一起让开', () => {
    const band = bottomBand({ legend: true, legendFontSize: 11 })
    const config = { ...BASE_CONFIG, showDataZoom: true }
    const option = optionOf(config, liveView(config, [1]))

    expect(asRecord(asArray(option.dataZoom)[0]).bottom).toBe(band.zoom)
    expect(asRecord(option.grid).bottom).toBe(band.grid)
    expect(band.zoom).toBeGreaterThan(4)
  })

  /** 验证图例字号增大时滑块底距同步上移。 */
  it('图例字号调大时滑块跟着往上让，写死一个常量会被图例顶穿', () => {
    const base = { ...BASE_CONFIG, showDataZoom: true }
    const small = optionOf(base, liveView(base, [1]))
    const large = optionOf({ ...base, legendFontSize: 28 }, liveView(base, [1]))

    expect(Number(asRecord(asArray(large.dataZoom)[0]).bottom)).toBeGreaterThan(
      Number(asRecord(asArray(small.dataZoom)[0]).bottom),
    )
  })

  /** 验证关闭图例时滑块贴底并收缩绘图区下边距。 */
  it('关掉图例时滑块回到贴底，绘图区少让一条带子', () => {
    const config = { ...BASE_CONFIG, showDataZoom: true, showLegend: false }
    const option = optionOf(config, liveView(config, [1]))

    expect(asRecord(asArray(option.dataZoom)[0]).bottom).toBe(4)
    expect(asRecord(option.grid).bottom).toBe(34)
  })

  /** 验证横向布局右侧为竖滑块预留空间且不额外抬高下边距。 */
  it('横向档让开的是右边那一条：滑块竖在右侧，值轴刻度与柱面读数都在那儿', () => {
    const config = {
      ...BASE_CONFIG,
      showDataZoom: true,
      chartStyle: 'horizontal',
    }
    const grid = asRecord(optionOf(config, liveView(config, [1])).grid)

    const slider = asRecord(
      asArray(optionOf(config, liveView(config, [1])).dataZoom)[0],
    )

    expect(grid.right).toBe(34)
    expect(grid.bottom).toBe(26)
    expect(Object.keys(slider)).not.toContain('bottom')
  })
})

/** 验证点击柱体时的互动值提取规则。 */
describe('点一根柱上抛的值', () => {
  /** 验证点击返回原始配置名称而非去重后的图例名。 */
  it('上抛配置里写的名称，不是带去重后缀的图例名', () => {
    const config = { [BAR_ITEMS_KEY]: [{ name: '甲' }, { name: '甲' }, {}] }
    const view = liveView(config, [1, 2, 3])

    expect(view.series[1]?.legendName).toBe('甲#1')
    expect(pickedBarValue(view, { seriesIndex: 1 })).toBe('甲')
  })

  /** 验证匿名行或越界索引点击返回空字符串。 */
  it('没起名的那几行点了不上抛，也不上抛一个「第 N 行」', () => {
    const config = { [BAR_ITEMS_KEY]: [{}] }
    const view = liveView(config, [1])

    expect(pickedBarValue(view, { seriesIndex: 0 })).toBe('')
    expect(pickedBarValue(view, { seriesIndex: 9 })).toBe('')
  })
})

/** 验证图表顶层背景、动画与图例开关配置。 */
describe('整块的顶层键', () => {
  /** 验证透明背景、默认关动画与自定义色板覆盖行为。 */
  it('背景透明、动画缺省关着，色板可被自定义色板整片顶掉', () => {
    const config = { ...BASE_CONFIG, palette: [{ color: 'var(--brand)' }] }
    const option = optionOf(config, liveView(config, [1, 2]))

    expect(option.backgroundColor).toBe('transparent')
    expect(option.animation).toBe(false)
    expect(asRecord(seriesAt(option, 0).itemStyle).color).toBe('tone-brand')
    expect(asRecord(seriesAt(option, 1).itemStyle).color).toBe('tone-brand')
  })

  /** 验证开启动画时同步输出动画时长配置。 */
  it('开了动画就把时长一起带上', () => {
    const option = optionOf(
      { ...BASE_CONFIG, animation: true, animationDuration: 300 },
      liveView(BASE_CONFIG, [1]),
    )

    expect(option.animation).toBe(true)
    expect(option.animationDuration).toBe(300)
  })

  /** 验证关闭图例时仅输出 show:false 并缩减底部留白。 */
  it('关掉图例只留 show:false，且圆心区不再给它让位', () => {
    const option = optionOf(
      { ...BASE_CONFIG, showLegend: false },
      liveView(BASE_CONFIG, [1]),
    )

    expect(option.legend).toEqual({ show: false })
    expect(asRecord(option.grid).bottom).toBe(6)
  })
})
