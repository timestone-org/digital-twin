/**
 * @fileoverview 校验构成环图配置生成器的扇区数据结构、图例状态映射、提示框与标签转义口径、环心读数及点击返回值契约。
 */
import { describe, expect, it } from 'vitest'

import type { ChartTheme } from '../../../src/shared/chart/theme'
import {
  buildPieOption,
  pickedSliceValue,
} from '../../../src/modules/pie-chart/option'
import {
  PIE_CENTER_LABELS,
  PIE_MIN_RING,
  PIE_OUTER_RADIUS_MIN,
} from '../../../src/modules/pie-chart/options'
import {
  buildSliceViews,
  SLICE_ITEMS_KEY,
  type SliceView,
} from '../../../src/modules/pie-chart/slices'

// 测试用图表主题令牌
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

const VARS: Record<string, string> = { '--brand': 'tone-brand' } // 测试用样式变量映射表

/**
 * 解析样式变量对应的色值字符串。
 * @param name 样式变量名
 */
function resolve(name: string): string {
  return VARS[name] ?? ''
}

/**
 * 将未知值收敛为普通对象记录。
 * @param value 待转换的输入值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值收敛为数组。
 * @param value 待转换的输入值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 调用格式化函数并转为字符串结果。
 * @param raw 待调用的格式化函数
 * @param params 传给格式化函数的参数
 */
function call(raw: unknown, params: unknown): string {
  return typeof raw === 'function'
    ? String((raw as (input: unknown) => unknown)(params))
    : ''
}

// 测试用三片扇区配置
const THREE = [
  { name: '光伏', unit: 'kWh' },
  { name: '市电', unit: 'kWh' },
  { name: '储能', unit: 'kWh' },
]

/**
 * 构建带指定读数与状态的扇区视图列表。
 * @param config 环图配置对象
 * @param numbers 各扇区读数列表
 * @param states 各扇区状态列表
 */
function viewsOf(
  config: Record<string, unknown>,
  numbers: readonly unknown[],
  states: readonly ('ok' | 'pending' | 'error')[] = [],
): SliceView[] {
  const slots: Record<string, { state: 'ok' | 'pending' | 'error' }> = {}
  numbers.forEach((_, index) => {
    slots[`sliceValues[${String(index)}].value`] = {
      state: states[index] ?? 'ok',
    }
  })
  return buildSliceViews({
    config,
    rows: numbers.map((value) => ({ value })),
    slots,
  })
}

/**
 * 生成环图渲染配置对象。
 * @param config 环图配置对象
 * @param views 扇区视图列表
 */
function optionOf(
  config: Record<string, unknown>,
  views: readonly SliceView[],
): Record<string, unknown> {
  return asRecord(buildPieOption(config, views, THEME, resolve))
}

/**
 * 提取图表配置中的主扇区序列对象。
 * @param option 环图渲染配置对象
 */
function seriesOf(option: Record<string, unknown>): Record<string, unknown> {
  return asRecord(asArray(option.series)[0])
}

const BASE = { [SLICE_ITEMS_KEY]: THREE } // 测试基础扇区配置

/** 扇区几何、状态占位、色彩与标签显隐测试。 */
describe('扇区', () => {
  /** 校验环心说明字号支持配置且保持默认值与上限钳制。 */
  it('环心说明可调字号且存量默认仍为 11 像素', () => {
    const config = { ...BASE, centerText: 'sum' }
    const views = viewsOf(config, [60, 20, 20])
    /**
     * 读取环心说明文字的字号配置。
     * @param value 待测环图配置对象
     */
    const size = (value: Record<string, unknown>) =>
      asRecord(asRecord(optionOf(value, views).title).subtextStyle).fontSize

    expect(size(config)).toBe(11)
    expect(size({ ...config, centerLabelFontSize: 15 })).toBe(15)
    expect(size({ ...config, centerLabelFontSize: 100 })).toBe(24)
  })

  /** 校验右侧读数图例布局及读数与状态展示。 */
  it('平面环图可在右侧显示绑定读数，并将扇区与合计留在左侧', () => {
    const config = { ...BASE, legendPosition: 'right', centerText: 'sum' }
    const views = viewsOf(config, [60, 20, null], ['ok', 'ok', 'pending'])
    const option = optionOf(config, views)
    const legend = asRecord(option.legend)

    expect(asArray(option.series)).toHaveLength(1)
    expect(seriesOf(option)).toMatchObject({
      right: '44%',
      center: ['50%', '50%'],
    })
    expect(asRecord(option.title)).toMatchObject({ left: '28%', text: '80' })
    expect(legend).toMatchObject({ orient: 'vertical', selectedMode: false })
    expect(call(legend.formatter, '光伏')).toContain('60kWh')
    expect(call(legend.formatter, '储能（等待读数）')).toBe('等待读数 · 储能')
  })

  /** 校验默认、底部图例及隐藏图例时的几何布局。 */
  it('缺省、显式底部与关闭图例时保留原有平面几何', () => {
    const views = viewsOf(BASE, [60, 20, 20])
    const legacy = optionOf(BASE, views)
    expect(seriesOf(legacy).center).toEqual(['50%', '45%'])
    expect(
      optionOf({ ...BASE, legendPosition: 'bottom' }, views).legend,
    ).toEqual(legacy.legend)
    const hidden = optionOf(
      { ...BASE, legendPosition: 'right', showLegend: false },
      views,
    )
    expect(seriesOf(hidden).center).toEqual(['50%', '50%'])
    expect(seriesOf(hidden).right).toBeUndefined()
    expect(hidden.legend).toEqual({ show: false })
    expect(hidden.media).toBeUndefined()
  })

  /** 校验倾斜厚环侧壁不可交互且右侧图例展示读数。 */
  it('倾斜厚环的侧壁不接收点击，右侧图例显示相同的绑定读数', () => {
    const config = { ...BASE, chartStyle: 'raised', showLegend: true }
    const views = viewsOf(config, [60, 20, 20])
    const option = optionOf(config, views)
    expect(option.media).toBeUndefined()
    const layers = asArray(option.series).map(asRecord)
    expect(layers.slice(0, -1).every((layer) => layer.silent === true)).toBe(
      true,
    )
    expect(layers.at(-1)?.center).toEqual(['28%', '45%'])
    const legend = asRecord(option.legend)
    expect(legend.orient).toBe('vertical')
    const view = views[0]
    expect(view).toBeDefined()
    if (view)
      expect(call(legend.formatter, view.legendName)).toContain(view.text)
  })

  /** 校验环形端点圆角支持主题继承、自定义、直角及实心饼忽略。 */
  it('环形端点可继承主题、改圆角或明确设为直角，实心饼沿用扇形', () => {
    const views = viewsOf(BASE, [60, 20, 20])
    /**
     * 读取主扇区序列的端点圆角值。
     * @param config 待测环图配置对象
     * @param cockpit 是否启用驾驶舱主题标志
     */
    const radius = (config: Record<string, unknown>, cockpit = false) => {
      const series = seriesOf(
        asRecord(buildPieOption(config, views, { ...THEME, cockpit }, resolve)),
      )
      return asRecord(series.itemStyle).borderRadius ?? 0
    }
    expect(radius(BASE)).toBe(0)
    expect(radius(BASE, true)).toBe(8)
    expect(radius({ ...BASE, sliceRadius: 0 }, true)).toBe(0)
    expect(radius({ ...BASE, sliceRadius: 4 })).toBe(4)
    expect(radius({ ...BASE, sliceRadius: 99 })).toBe(24)
    expect(radius({ ...BASE, chartStyle: 'pie', sliceRadius: 4 }, true)).toBe(0)
  })

  /** 校验无读数扇区保留占位并使用空值。 */
  it('没读数的那几片也占着 data 的位置，值给 null 而不是被剔掉', () => {
    const views = viewsOf(BASE, [60, 20, 20], ['ok', 'pending', 'error'])
    const data = asArray(seriesOf(optionOf(BASE, views)).data)

    expect(data.map((item) => asRecord(item).name)).toEqual([
      '光伏',
      '市电（等待读数）',
      '储能（读取失败）',
    ])
    expect(data.map((item) => asRecord(item).value)).toEqual([60, null, null])
  })

  /** 校验图例名称均可在扇区数据项中找到对应条目。 */
  it('图例上每一个名字都在 data 里找得到，否则那一条图例根本不会被创建', () => {
    const config = { ...BASE, showLegend: true }
    const views = viewsOf(config, [60, 20, 20], ['ok', 'pending', 'error'])
    const option = optionOf(config, views)
    const names = asArray(seriesOf(option).data).map(
      (item) => asRecord(item).name,
    )

    for (const item of asArray(asRecord(option.legend).data)) {
      expect(names).toContain(asRecord(item).name)
    }
  })

  /** 校验无读数扇区置灰并隐藏标签及引导线。 */
  it('没读数的那几片置灰、且逐项关掉标签与引线', () => {
    const views = viewsOf(BASE, [60, 20, 20], ['ok', 'error', 'ok'])
    const data = asArray(seriesOf(optionOf(BASE, views)).data).map((item) =>
      asRecord(item),
    )

    expect(asRecord(data[1]?.itemStyle).color).toBe('tone-muted')
    expect(asRecord(data[1]?.label).show).toBe(false)
    expect(asRecord(data[1]?.labelLine).show).toBe(false)
    expect(Object.keys(asRecord(data[0]))).not.toContain('label')
  })

  /** 校验全零读数时不强制等分圆环。 */
  it('读数全是 0 时不等分圆：那是凭空造出来的「各占 1/N」', () => {
    expect(
      seriesOf(optionOf(BASE, viewsOf(BASE, [0, 0, 0]))).stillShowZeroSum,
    ).toBe(false)
  })

  /** 校验无读数空环颜色跟随主题分隔色。 */
  it('没有读数时的空环跟主题的弱分隔色，不用 echarts 自带的浅灰', () => {
    const series = seriesOf(optionOf(BASE, viewsOf(BASE, [null, null, null])))

    expect(asRecord(series.emptyCircleStyle).color).toBe('tone-split')
  })

  /** 校验扇区固定色优先于色板且未指定时按顺序取色。 */
  it('逐片固定色压过色板，没填的按文档序取色板', () => {
    const config = {
      [SLICE_ITEMS_KEY]: [
        { name: '光伏' },
        { name: '市电', color: 'var(--brand)' },
        { name: '储能' },
      ],
    }
    const data = asArray(
      seriesOf(optionOf(config, viewsOf(config, [1, 2, 3]))).data,
    )

    expect(
      data.map((item) => asRecord(asRecord(item).itemStyle).color),
    ).toEqual(['tone-a', 'tone-brand', 'tone-c'])
  })

  /** 校验某扇区异常时后续扇区色板下标保持不变。 */
  it('前面一片断了，后面那几片的颜色不跟着挪一格', () => {
    const views = viewsOf(BASE, [1, 2, 3], ['error', 'ok', 'ok'])
    const data = asArray(seriesOf(optionOf(BASE, views)).data)

    expect(
      data.map((item) => asRecord(asRecord(item).itemStyle).color),
    ).toEqual(['tone-muted', 'tone-b', 'tone-c'])
  })

  /** 校验实心饼与环形的内外半径配置。 */
  it('实心饼从圆心起画，环形留出内半径', () => {
    const views = viewsOf(BASE, [1])

    expect(
      seriesOf(optionOf({ ...BASE, chartStyle: 'pie' }, views)).radius,
    ).toEqual(['0%', '66%'])
    expect(
      seriesOf(
        optionOf(
          { ...BASE, chartStyle: 'donut', innerRadius: 40, outerRadius: 70 },
          views,
        ),
      ).radius,
    ).toEqual(['40%', '70%'])
  })

  /** 校验内半径不小于外半径时保留最小环带宽度。 */
  it('内半径不小于外半径时被压回去，环带因此不会宽度为 0', () => {
    const radius = seriesOf(
      optionOf(
        { ...BASE, chartStyle: 'donut', innerRadius: 90, outerRadius: 70 },
        viewsOf(BASE, [1]),
      ),
    ).radius

    expect(radius).toEqual([`${String(70 - PIE_MIN_RING)}%`, '70%'])
  })

  /** 校验零外半径被钳制到最小可见值。 */
  it('手工配置的零外半径也会夹到可见下限', () => {
    const radius = seriesOf(
      optionOf(
        { ...BASE, chartStyle: 'pie', outerRadius: 0 },
        viewsOf(BASE, [1]),
      ),
    ).radius

    expect(radius).toEqual(['0%', `${String(PIE_OUTER_RADIUS_MIN)}%`])
  })

  /** 校验玫瑰图启用半径映射而普通环形不设置该选项。 */
  it('玫瑰档把占比也映射到半径，另外两档不写这个键', () => {
    const views = viewsOf(BASE, [1])

    expect(
      seriesOf(optionOf({ ...BASE, chartStyle: 'rose' }, views)).roseType,
    ).toBe('radius')
    expect(
      Object.keys(seriesOf(optionOf({ ...BASE, chartStyle: 'donut' }, views))),
    ).not.toContain('roseType')
  })

  /** 校验关闭数值标签时同时隐藏引导线。 */
  it('关掉数值标签时引线也跟着不画', () => {
    const views = viewsOf(BASE, [1])
    const off = seriesOf(optionOf({ ...BASE, showValueLabel: false }, views))

    expect(asRecord(off.label).show).toBe(false)
    expect(asRecord(off.labelLine).show).toBe(false)
  })
})

/** 扇区标签与提示框各自的转义策略测试。 */
describe('两处相反的转义口径', () => {
  /** 校验扇区标签保持原样文案且越界下标返回空串。 */
  it('扇区标签走 canvas，原样写名字与读数', () => {
    const config = { ...BASE, showValueLabel: true }
    const label = asRecord(
      seriesOf(optionOf(config, viewsOf(config, [75, 25]))).label,
    )

    expect(call(label.formatter, { dataIndex: 0 })).toBe('光伏\n75kWh · 75%')
    expect(call(label.formatter, { dataIndex: 9 })).toBe('')
  })

  /** 校验提示框对名称和单位执行文本转义。 */
  it('提示框的返回值被原样 innerHTML，名字与单位逐段转义', () => {
    const config = { [SLICE_ITEMS_KEY]: [{ name: '<b>光伏', unit: ' & 备用' }] }
    const tooltip = asRecord(optionOf(config, viewsOf(config, [12])).tooltip)

    expect(call(tooltip.formatter, { dataIndex: 0 })).toBe(
      '&lt;b&gt;光伏<br/>12 &amp; 备用 · 100%',
    )
    expect(call(tooltip.formatter, {})).toBe('')
  })

  /** 校验无占比时标签和提示框均省略百分号。 */
  it('算不出占比时两处都只写读数，不挂一个空的百分号', () => {
    const config = { ...BASE, showValueLabel: true }
    const views = viewsOf(config, [0, 0])
    const option = optionOf(config, views)
    const label = asRecord(seriesOf(option).label)

    expect(call(label.formatter, { dataIndex: 0 })).toBe('光伏\n0kWh')
    expect(call(asRecord(option.tooltip).formatter, { dataIndex: 1 })).toBe(
      '市电<br/>0kWh',
    )
  })

  /** 校验前序扇区异常时标签与提示框下标仍按原始顺序对应。 */
  it('下标按文档序取：前面一片断了，标签不许串到相邻那一片上', () => {
    const config = { ...BASE, showValueLabel: true }
    const views = viewsOf(config, [10, 30, 70], ['error', 'ok', 'ok'])
    const option = optionOf(config, views)
    const label = asRecord(seriesOf(option).label)

    expect(call(label.formatter, { dataIndex: 1 })).toBe('市电\n30kWh · 30%')
    expect(call(label.formatter, { dataIndex: 0 })).toBe('')
    expect(call(asRecord(option.tooltip).formatter, { dataIndex: 0 })).toBe(
      '光伏（读取失败）',
    )
  })

  /** 校验关闭提示框时仅输出隐藏标志。 */
  it('关掉提示框就只留一个 show:false，不留半份样式', () => {
    expect(
      optionOf({ ...BASE, showTooltip: false }, viewsOf(BASE, [1])).tooltip,
    ).toEqual({ show: false })
  })
})

/** 图例状态展示、交互禁用与布局让位测试。 */
describe('图例是逐片状态的唯一承载面', () => {
  /** 校验异常扇区在图例保留并按状态应用弱化色。 */
  it('配了但没数的那几片仍列在图例上，取不到的那一条文字置灰', () => {
    const config = { ...BASE, showLegend: true }
    const views = viewsOf(config, [60, 20, 20], ['ok', 'pending', 'error'])
    const legend = asRecord(optionOf(config, views).legend)
    const data = asArray(legend.data).map((item) => asRecord(item))

    expect(data.map((item) => item.name)).toEqual([
      '光伏',
      '市电（等待读数）',
      '储能（读取失败）',
    ])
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

  /** 校验图例关闭切换交互。 */
  it('图例不许点：点掉一片会让圆心角重新归一，而占比是一次算死的', () => {
    const config = { ...BASE, showLegend: true }
    const legend = asRecord(optionOf(config, viewsOf(config, [60, 40])).legend)

    expect(legend.selectedMode).toBe(false)
  })

  /** 校验弱化色缺失时省略对应颜色属性。 */
  it('主题取不到弱化色时省掉那个键，不写空串', () => {
    const config = { ...BASE, showLegend: true }
    const bare: ChartTheme = { ...THEME, textMuted: '' }
    const views = buildSliceViews({
      config,
      rows: [{ value: 1 }],
      slots: { 'sliceValues[0].value': { state: 'error' } },
    })
    const legend = asRecord(
      asRecord(buildPieOption(config, views, bare, resolve)).legend,
    )
    const first = asRecord(asArray(legend.data)[0])

    expect(Object.keys(asRecord(first.textStyle))).not.toContain('color')
    expect(Object.keys(asRecord(first.itemStyle))).not.toContain('color')
  })

  /** 校验图例默认展示并支持显式关闭。 */
  it('缺省开着：关着的话取不到的那几片在屏上一个字都没有', () => {
    const views = viewsOf(BASE, [1])

    expect(asRecord(optionOf(BASE, views).legend).show).toBeUndefined()
    expect(optionOf({ ...BASE, showLegend: false }, views).legend).toEqual({
      show: false,
    })
  })

  /** 校验开启图例时圆心上移留出底部空间。 */
  it('开了图例时圆心上提，给底部那条图例让位', () => {
    const views = viewsOf(BASE, [1])

    expect(seriesOf(optionOf(BASE, views)).center).toEqual(['50%', '45%'])
    expect(
      seriesOf(optionOf({ ...BASE, showLegend: false }, views)).center,
    ).toEqual(['50%', '50%'])
  })
})

/** 扇区点击上抛值解析测试。 */
describe('点一片上抛的值', () => {
  /** 校验点击上抛原始配置名称而非去重后的图例名。 */
  it('上抛配置里写的名称，不是带去重后缀的图例名', () => {
    const config = {
      [SLICE_ITEMS_KEY]: [{ name: '光伏' }, { name: '光伏' }, {}],
    }
    const views = viewsOf(config, [1, 2, 3])

    expect(views[1]?.legendName).toBe('光伏#1')
    expect(pickedSliceValue(views, { dataIndex: 1 })).toBe('光伏')
  })

  /** 校验未命名或越界扇区点击时返回空字符串。 */
  it('没起名的那几片点了不上抛，也不上抛一个「第 N 片」', () => {
    const config = { [SLICE_ITEMS_KEY]: [{}] }
    const views = viewsOf(config, [1])

    expect(pickedSliceValue(views, { dataIndex: 0 })).toBe('')
    expect(pickedSliceValue(views, { dataIndex: 9 })).toBe('')
  })
})

/** 环心汇总读数的计算、单位与显示条件测试。 */
describe('环心读数', () => {
  /** 校验默认配置不输出环心标题。 */
  it('缺省不画，也不留一个空标题占着圆心', () => {
    expect(Object.keys(optionOf(BASE, viewsOf(BASE, [1])))).not.toContain(
      'title',
    )
  })

  /** 校验合计模式仅累加当前有效扇区。 */
  it('合计只加当前画得出来的那几片', () => {
    const config = {
      ...BASE,
      chartStyle: 'donut',
      centerText: 'sum',
      precision: 0,
    }
    const views = viewsOf(config, [60, 20, 20], ['ok', 'ok', 'error'])
    const title = asRecord(optionOf(config, views).title)

    expect(title.text).toBe('80')
    expect(title.subtext).toBe(PIE_CENTER_LABELS.sum)
  })

  /** 校验最大值模式取原读数且计数模式不附带单位。 */
  it('最大片取的是读数不是占比，片数不带小数或单位', () => {
    const shared = {
      ...BASE,
      chartStyle: 'donut',
      precision: 0,
      centerUnit: '',
    }
    const views = viewsOf(shared, [60, 25])

    expect(
      asRecord(optionOf({ ...shared, centerText: 'max' }, views).title).text,
    ).toBe('60')
    expect(
      asRecord(
        optionOf({ ...shared, centerText: 'count', centerUnit: '台' }, views)
          .title,
      ).text,
    ).toBe('2')
  })

  /** 校验环心单位留空时继承整块单位、填写时优先覆盖。 */
  it('环心单位留空时合计跟随整块的单位', () => {
    const config = {
      ...BASE,
      chartStyle: 'donut',
      centerText: 'sum',
      unit: 'kWh',
      precision: 0,
    }

    expect(
      asRecord(optionOf(config, viewsOf(config, [60, 20])).title).text,
    ).toBe('80kWh')
    expect(
      asRecord(
        optionOf({ ...config, centerUnit: '台' }, viewsOf(config, [60, 20]))
          .title,
      ).text,
    ).toBe('80台')
  })

  /** 校验实心饼忽略环心读数配置。 */
  it('实心饼没有心可写，配了也不画', () => {
    const config = { ...BASE, chartStyle: 'pie', centerText: 'sum' }

    expect(Object.keys(optionOf(config, viewsOf(config, [1])))).not.toContain(
      'title',
    )
  })

  /** 校验无可用扇区时不渲染环心读数。 */
  it('一片都画不出来时不画环心，免得中间挂一个 0', () => {
    const config = { ...BASE, chartStyle: 'donut', centerText: 'sum' }
    const views = viewsOf(config, [1, 2, 3], ['error', 'error', 'pending'])

    expect(Object.keys(optionOf(config, views))).not.toContain('title')
  })

  /** 校验全零读数时不渲染环心读数。 */
  it('读数全为 0 时不画环心，免得与空态文案在圆心重叠', () => {
    const config = { ...BASE, chartStyle: 'donut', centerText: 'sum' }
    const views = viewsOf(config, [0, 0])

    expect(Object.keys(optionOf(config, views))).not.toContain('title')
  })

  /** 校验环心标题锚定圆心并随图例布局联动位移。 */
  it('环心那一段锚在圆心上，不随文字长度左右漂，也跟着圆心一起上提', () => {
    const config = { ...BASE, chartStyle: 'donut', centerText: 'count' }
    const title = asRecord(
      optionOf({ ...config, showLegend: false }, viewsOf(config, [1])).title,
    )

    expect(title.left).toBe('50%')
    expect(title.top).toBe('50%')
    expect(asRecord(optionOf(config, viewsOf(config, [1])).title).top).toBe(
      '45%',
    )
    expect(title.textAlign).toBe('center')
    expect(title.textVerticalAlign).toBe('middle')
  })
})

/** 背景色、动画与自定义色板等顶层配置测试。 */
describe('整块的顶层键', () => {
  /** 校验透明背景、默认关闭动画及自定义色板覆盖行为。 */
  it('背景透明、动画缺省关着，色板可被自定义色板整片顶掉', () => {
    const config = {
      ...BASE,
      palette: [{ color: 'var(--brand)' }],
    }
    const option = optionOf(config, viewsOf(config, [1, 2]))
    const data = asArray(seriesOf(option).data)

    expect(option.backgroundColor).toBe('transparent')
    expect(option.animation).toBe(false)
    expect(
      data.map((item) => asRecord(asRecord(item).itemStyle).color),
    ).toEqual(['tone-brand', 'tone-brand'])
  })

  /** 校验开启动画时同步输出动画时长。 */
  it('开了动画就把时长一起带上', () => {
    const option = optionOf(
      { ...BASE, animation: true, animationDuration: 300 },
      viewsOf(BASE, [1]),
    )

    expect(option.animation).toBe(true)
    expect(option.animationDuration).toBe(300)
  })
})
