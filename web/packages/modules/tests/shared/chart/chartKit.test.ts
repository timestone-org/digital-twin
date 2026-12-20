/** @fileoverview 验证图表配置片段构建函数的数值格式化、转义、样式生成、坐标轴与动画选项契约。 */
import { describe, expect, it, vi } from 'vitest'

import {
  animationOpts,
  areaFade,
  cartesianGrid,
  categoryAxis,
  dataLabel,
  bottomBand,
  dataZoomSlider,
  escapeHtml,
  legendStyle,
  linearGradient,
  markLineRef,
  resolvePalette,
  tooltipStyle,
  TRANSPARENT_BG,
  valueAxis,
  valueText,
  visualMapContinuous,
} from '../../../src/shared/chart/chartKit'
import type { ChartTheme } from '../../../src/shared/chart/theme'

/**
 * 构造测试用图表主题对象。
 * @param patch 需要覆盖的主题字段
 */
function theme(patch: Partial<ChartTheme> = {}): ChartTheme {
  return {
    palette: [],
    text: '',
    textMuted: '',
    axisLine: '',
    splitLine: '',
    accent: '',
    idle: '',
    tooltipBg: '',
    tooltipBorder: '',
    ...patch,
  }
}

/** 验证数值文本格式化规则。 */
describe('valueText', () => {
  /** 验证空值与 NaN 输出占位符且真实 0 正常显示。 */
  it('缺值显「—」，真实 0 照常显 0', () => {
    expect(valueText(null, 2)).toBe('—')
    expect(valueText(Number.NaN, 2)).toBe('—')
    expect(valueText(0, 2)).toBe('0')
  })

  /** 验证去除尾随零且不添加千分位分隔符。 */
  it('按小数位去尾随零、不加千分位', () => {
    expect(valueText(1234.5, 2)).toBe('1234.5')
    expect(valueText(1.239, 2)).toBe('1.24')
  })

  /** 验证小数位数越界时钳制到 0 至 6。 */
  it('小数位越界钳到 [0,6]——手编配置绕得过面板的 min/max', () => {
    expect(valueText(1.23456789, 99)).toBe('1.234568')
    expect(valueText(1.5, -3)).toBe('2')
  })

  /** 验证未指定小数位数时最多保留两位小数。 */
  it('不给小数位时最多两位', () => {
    expect(valueText(1.239, null)).toBe('1.24')
  })

  /** 验证单位文本拼接在数值末尾。 */
  it('单位拼在数值后面', () => {
    expect(valueText(20, 0, '℃')).toBe('20℃')
  })
})

/** 验证 HTML 特殊字符转义规则。 */
describe('escapeHtml', () => {
  /** 验证五个 HTML 危险字符全部被转义。 */
  it('五个危险字符全部转义', () => {
    expect(escapeHtml(`<img src=x onerror="y">&'`)).toBe(
      '&lt;img src=x onerror=&quot;y&quot;&gt;&amp;&#39;',
    )
  })

  /** 验证数字值转换为对应文本。 */
  it('数字照常转成文本', () => {
    expect(escapeHtml(0)).toBe('0')
  })

  /** 验证非文本与非数字值返回空字符串。 */
  it('不是文本的一律给空串，不显示「[object Object]」这种东西', () => {
    expect(escapeHtml(null)).toBe('')
    expect(escapeHtml({})).toBe('')
  })
})

/** 验证提示框样式配置生成规则。 */
describe('tooltipStyle', () => {
  /** 验证缺少主题色时不输出边框与颜色值。 */
  it('取不到颜色时不画边框、也不写色键', () => {
    expect(tooltipStyle(theme())).toEqual({
      backgroundColor: undefined,
      borderColor: undefined,
      borderWidth: 0,
      textStyle: { fontSize: 12 },
    })
  })

  /** 验证驾驶舱主题提示框附带限界与背景模糊并保留字号。 */
  it('驾驶舱提示框添加模糊与限界，保留显式字号', () => {
    const style = tooltipStyle(theme({ cockpit: true }), { fontSize: 15 })

    expect(style).toMatchObject({
      confine: true,
      borderRadius: 10,
      textStyle: { fontSize: 15 },
    })
    expect(style.extraCssText).toContain('backdrop-filter:blur(8px)')
  })

  /** 验证提供边框色时设置 1px 边框与文字颜色。 */
  it('有边框色才给 1px 边', () => {
    const style = tooltipStyle(theme({ tooltipBorder: 'red', text: 'white' }))

    expect(style).toMatchObject({
      borderColor: 'red',
      borderWidth: 1,
      textStyle: { fontSize: 12, color: 'white' },
    })
  })

  /** 验证提示框字号支持覆盖。 */
  it('字号可覆盖', () => {
    expect(tooltipStyle(theme(), { fontSize: 14 })).toMatchObject({
      textStyle: { fontSize: 14 },
    })
  })
})

/** 验证图例样式配置生成规则。 */
describe('legendStyle', () => {
  /** 验证默认贴底且启用横向滚动。 */
  it('缺省贴底、横向滚动', () => {
    expect(legendStyle(theme())).toMatchObject({
      type: 'scroll',
      bottom: 0,
    })
  })

  /** 验证指定 top 时省略 bottom 定位键。 */
  it('给了 top 就不再写 bottom——两个都写 echarts 只认一个', () => {
    const legend = legendStyle(theme(), { top: 6, bottom: 12 })

    expect(legend.top).toBe(6)
    expect('bottom' in legend).toBe(false)
  })

  /** 验证未指定的定位与数据键均不输出。 */
  it('没给的定位键一个都不写', () => {
    const legend = legendStyle(theme())

    expect('left' in legend).toBe(false)
    expect('right' in legend).toBe(false)
    expect('data' in legend).toBe(false)
  })

  /** 验证显式传入的图例选项按原值输出。 */
  it('给了才写 left / right / data / selectedMode', () => {
    const legend = legendStyle(theme(), {
      left: 'center',
      right: 10,
      data: ['a'],
      selectedMode: false,
      orient: 'vertical',
    })

    expect(legend).toMatchObject({
      left: 'center',
      right: 10,
      data: ['a'],
      selectedMode: false,
      orient: 'vertical',
    })
  })
})

/** 验证直角坐标系网格配置生成规则。 */
describe('cartesianGrid', () => {
  /** 验证启用图例时增加底部留白。 */
  it('有图例时给底部让出位置', () => {
    expect(cartesianGrid({ legend: true }).bottom).toBe(26)
    expect(cartesianGrid().bottom).toBe(6)
  })

  /** 验证四边边距支持百分比字符串与数值。 */
  it('四边可以给百分比串', () => {
    expect(cartesianGrid({ left: '3%', top: 32 })).toMatchObject({
      left: '3%',
      top: 32,
    })
  })

  /** 验证默认输出边界包含配置且不输出废弃键。 */
  it('缺省把刻度文字与轴名收进留白之内，不写 echarts 6 上作废了的那个键', () => {
    const grid = cartesianGrid()

    expect(grid).toMatchObject({
      outerBoundsMode: 'same',
      outerBoundsContain: 'all',
    })
    expect('containLabel' in grid).toBe(false)
  })

  /** 验证关闭边界收拢选项时省略对应配置键。 */
  it('显式关掉那一档就一个键都不写，交回 echarts 缺省的按画布收', () => {
    const grid = cartesianGrid({ labelsInside: false })

    expect('outerBoundsMode' in grid).toBe(false)
    expect('outerBoundsContain' in grid).toBe(false)
  })
})

/** 验证类目轴配置生成规则。 */
describe('categoryAxis', () => {
  /** 验证未传入间隔时省略 interval 键。 */
  it('不给抽稀间隔时不写这个键——写 undefined 与写 0 一样会关掉自动抽稀', () => {
    const axis = categoryAxis(theme(), ['a'])
    const label = axis.axisLabel as Record<string, unknown>

    expect('interval' in label).toBe(false)
  })

  /** 验证传入间隔时写入 axisLabel.interval。 */
  it('给了间隔才写', () => {
    const axis = categoryAxis(theme(), ['a'], { interval: 2 })

    expect(axis.axisLabel).toMatchObject({ interval: 2 })
  })

  /** 验证轴标签与轴名颜色支持主题默认与显式覆盖。 */
  it('轴文本色缺省取次要文字色，可逐轴覆盖', () => {
    const axis = categoryAxis(theme({ textMuted: 'muted' }), [], {
      nameColor: 'own',
    })

    expect(axis.axisLabel).toMatchObject({ color: 'muted', fontSize: 11 })
    expect(axis.nameTextStyle).toMatchObject({ color: 'own' })
  })
})

/** 验证数值轴配置生成规则。 */
describe('valueAxis', () => {
  /** 验证关闭分隔线时仅输出 show 为 false。 */
  it('splitLine 关掉时只写 show:false', () => {
    expect(valueAxis(theme(), { splitLine: false }).splitLine).toEqual({
      show: false,
    })
  })

  /** 验证默认开启分隔线并使用主题分隔线色。 */
  it('默认画分隔线，颜色取主题', () => {
    expect(valueAxis(theme({ splitLine: 'line' })).splitLine).toEqual({
      lineStyle: { color: 'line' },
    })
  })

  /** 验证 scale 选项原样透传。 */
  it('scale 透传——高基线上的窄幅波动只有它能看出来', () => {
    expect(valueAxis(theme(), { scale: true }).scale).toBe(true)
  })
})

/** 验证数值标签配置生成规则。 */
describe('dataLabel', () => {
  /** 验证数值标签默认顶部显示并使用次要文字色。 */
  it('缺省显示在顶端、取次要文字色', () => {
    expect(dataLabel(theme({ textMuted: 'muted' }))).toMatchObject({
      show: true,
      position: 'top',
      fontSize: 11,
      color: 'muted',
    })
  })

  /** 验证未指定字体时省略 fontFamily 键。 */
  it('不给字体时不写这个键，继承 echarts 默认', () => {
    expect('fontFamily' in dataLabel(theme())).toBe(false)
  })

  /** 验证 hideZero 隐藏数值零同时保留空值占位符。 */
  it('hideZero 只吞真实 0，缺值仍然显「—」', () => {
    const label = dataLabel(theme(), { hideZero: true })
    const format = label.formatter as (p: { value: unknown }) => string

    expect(format({ value: 0 })).toBe('')
    expect(format({ value: '0.00' })).toBe('')
    expect(format({ value: null })).toBe('—')
    expect(format({ value: 3 })).toBe('3')
  })

  /** 验证 hideZero 与自定义格式化函数组合生效。 */
  it('hideZero 包在自定义 formatter 外面', () => {
    const label = dataLabel(theme(), {
      hideZero: true,
      formatter: (p) => `[${String(p.value)}]`,
    })
    const format = label.formatter as (p: { value: unknown }) => string

    expect(format({ value: 0 })).toBe('')
    expect(format({ value: 3 })).toBe('[3]')
  })

  /** 验证关闭 hideZero 时直接复用原始格式化函数引用。 */
  it('不开 hideZero 时 formatter 连引用都不换', () => {
    /**
     * 将数据项值转换为字符串。
     * @param p 数据项参数
     */
    const formatter = (p: { value: unknown }) => String(p.value)

    expect(dataLabel(theme(), { formatter }).formatter).toBe(formatter)
  })
})

/** 验证线性渐变配置生成规则。 */
describe('linearGradient', () => {
  /** 验证默认生成自上而下的竖向渐变。 */
  it('竖向渐变自上而下', () => {
    expect(
      linearGradient([
        [0, 'a'],
        [1, 'b'],
      ]),
    ).toEqual({
      type: 'linear',
      x: 0,
      y: 0,
      x2: 0,
      y2: 1,
      colorStops: [
        { offset: 0, color: 'a' },
        { offset: 1, color: 'b' },
      ],
      global: false,
    })
  })

  /** 验证横向模式生成自左而右的渐变方向。 */
  it('横向渐变自左而右', () => {
    expect(linearGradient([], 'h')).toMatchObject({ x2: 1, y2: 0 })
  })
})

/** 验证面积渐变色生成规则。 */
describe('areaFade', () => {
  /** 验证主色可解析时生成同色透明渐变。 */
  it('由主色派生上浓下透', () => {
    expect(areaFade('#000000', 0.5)).toMatchObject({
      colorStops: [
        { offset: 0, color: 'rgba(0, 0, 0, 0.5)' },
        { offset: 1, color: 'rgba(0, 0, 0, 0)' },
      ],
    })
  })

  /** 验证主色不可解析时退回主色至透明渐变。 */
  it('主色解析不了时退到「主色 → 透明」，两端不会同色画成实心', () => {
    expect(areaFade('hsl(200 50% 50%)')).toMatchObject({
      colorStops: [
        { offset: 0, color: 'hsl(200 50% 50%)' },
        { offset: 1, color: 'transparent' },
      ],
    })
  })

  /** 验证空颜色值返回 undefined。 */
  it('缺色给 undefined，调用方据此省掉整个 areaStyle', () => {
    expect(areaFade('')).toBeUndefined()
  })
})

/** 验证参考线配置生成规则。 */
describe('markLineRef', () => {
  /** 验证支持传入单条水平参考线配置。 */
  it('单条也收，画成绑值轴的水平线', () => {
    const mark = markLineRef(theme({ accent: 'accent' }), { value: 1013.25 })

    expect(mark).toMatchObject({ silent: true, symbol: 'none' })
    expect(mark.data).toEqual([
      {
        yAxis: 1013.25,
        label: { show: false },
        lineStyle: { type: 'dashed', color: 'accent' },
      },
    ])
  })

  /** 验证指定 x 轴时生成垂直参考线。 */
  it('axis:x 画成绑类目轴的垂直线', () => {
    const mark = markLineRef(theme(), [{ value: 3, axis: 'x' }])

    expect(mark.data).toMatchObject([{ xAxis: 3 }])
  })

  /** 验证标签文字、颜色与线型可按条配置。 */
  it('有文字才画 label，颜色与线型逐条可覆盖', () => {
    const mark = markLineRef(theme({ accent: 'accent' }), [
      { value: 1, label: '基线', color: 'red', lineType: 'solid' },
    ])

    expect(mark.data).toEqual([
      {
        yAxis: 1,
        label: { formatter: '基线', fontSize: 10, color: 'red' },
        lineStyle: { type: 'solid', color: 'red' },
      },
    ])
  })

  /** 验证传入空数组返回空参考线数据。 */
  it('空数组等价于没配参考线', () => {
    expect(markLineRef(theme(), []).data).toEqual([])
  })
})

/** 验证缩放滑块配置生成规则。 */
describe('dataZoomSlider', () => {
  /** 验证横向缩放条绑定 x 轴并仅设置高度尺寸。 */
  it('横向时绑 x 轴、只写高度这一档几何', () => {
    const [slider, inside] = dataZoomSlider(theme())

    expect(slider).toMatchObject({
      type: 'slider',
      orient: 'horizontal',
      xAxisIndex: 0,
      start: 0,
      end: 100,
      height: 14,
    })
    expect('width' in (slider ?? {})).toBe(false)
    expect(inside).toMatchObject({ type: 'inside', xAxisIndex: 0 })
  })

  /** 验证纵向缩放条绑定 y 轴并仅设置宽度尺寸。 */
  it('纵向时绑 y 轴、只写宽度这一档几何', () => {
    const [slider] = dataZoomSlider(theme(), { orient: 'vertical', start: 20 })

    expect(slider).toMatchObject({ yAxisIndex: 0, width: 14, start: 20 })
    expect('height' in (slider ?? {})).toBe(false)
    expect('bottom' in (slider ?? {})).toBe(false)
  })

  /** 验证横向缩放条支持自定义 bottom 偏移。 */
  it('横向时收得下抬高的落位：底下还摆着图例时要抬到它上面去', () => {
    const [slider] = dataZoomSlider(theme(), { bottom: 27 })

    expect(slider).toMatchObject({ height: 14, bottom: 27 })
  })

  /** 验证纵向缩放条忽略 bottom 偏移。 */
  it('纵向档不认这一档落位：横竖各写各的几何键', () => {
    const [slider] = dataZoomSlider(theme(), { orient: 'vertical', bottom: 27 })

    expect('bottom' in (slider ?? {})).toBe(false)
  })
})

/** 验证底部图例与缩放条留白计算规则。 */
describe('bottomBand', () => {
  /** 验证无图例时缩放条贴底且绘图区仅让出缩放条高度。 */
  it('没有图例时滑块贴底，绘图区只让开滑块那一条', () => {
    expect(bottomBand({ legend: false })).toEqual({ zoom: 4, grid: 34 })
  })

  /** 验证有图例时缩放条上移至图例上方。 */
  it('有图例时滑块整条抬到图例之上，绘图区把两条一起让开', () => {
    const band = bottomBand({ legend: true })

    expect(band.zoom).toBeGreaterThan(19)
    expect(band.grid).toBe(band.zoom + 30)
  })

  /** 验证图例字号增大时同步上移缩放条与绘图区底边距。 */
  it('图例带子跟着字号走：字号调大滑块再往上让', () => {
    const small = bottomBand({ legend: true, legendFontSize: 11 })
    const large = bottomBand({ legend: true, legendFontSize: 28 })

    expect(large.zoom - small.zoom).toBe(17)
    expect(large.grid - small.grid).toBe(17)
  })

  /** 验证负字号钳制为零。 */
  it('手编的负字号钳回 0，不把滑块拉回图例里', () => {
    expect(bottomBand({ legend: true, legendFontSize: -40 })).toEqual(
      bottomBand({ legend: true, legendFontSize: 0 }),
    )
  })
})

/** 验证连续视觉映射配置生成规则。 */
describe('visualMapContinuous', () => {
  /** 验证默认与发散模式各自选取对应主题色阶。 */
  it('色阶缺省取顺序色，diverging 取发散色', () => {
    const palette = theme({ palette: ['p0', 'p1', 'p2', 'p3', 'p4'] })

    expect(visualMapContinuous(palette, { min: 0, max: 1 }).inRange).toEqual({
      color: ['p4', 'p0', 'p1', 'p2', 'p3'],
    })
    expect(
      visualMapContinuous(palette, { min: 0, max: 1, diverging: true }).inRange,
    ).toEqual({ color: ['p0', 'p3'] })
  })

  /** 验证显式传入色阶时优先使用调用方色阶。 */
  it('调用方给了色阶就用它', () => {
    const map = visualMapContinuous(theme(), {
      min: 0,
      max: 1,
      colors: ['a', 'b'],
    })

    expect(map.inRange).toEqual({ color: ['a', 'b'] })
  })

  /** 验证无法派生颜色时不输出 inRange 配置。 */
  it('一个色都派生不出来时不写 inRange，交回 echarts 默认', () => {
    expect(visualMapContinuous(theme(), { min: 0, max: 1 }).inRange).toBe(
      undefined,
    )
  })

  /** 验证指定 top 时不再设置默认 bottom。 */
  it('给了 top 就不再兜底 bottom', () => {
    expect(
      visualMapContinuous(theme(), { min: 0, max: 1, top: 4 }),
    ).toMatchObject({ top: 4, bottom: undefined })
  })
})

/** 验证动画选项生成规则。 */
describe('animationOpts', () => {
  /** 验证动画默认关闭且时长默认 600ms。 */
  it('缺省关：实时刷新不该带滑动与形变', () => {
    expect(animationOpts({})).toEqual({
      animation: false,
      animationDuration: 600,
      animationEasing: 'cubicOut',
    })
  })

  /** 验证启用动画后首次与更新动画共用配置时长。 */
  it('启用动画后，数据刷新与首次绘制使用配置的同一时长', () => {
    expect(
      animationOpts({ animation: true, animationDuration: 175 }),
    ).toMatchObject({
      animationDuration: 175,
      animationDurationUpdate: 175,
    })
  })

  /** 验证仅布尔值 true 会启用动画。 */
  it('只有真的 true 才算开', () => {
    expect(animationOpts({ animation: 'true' }).animation).toBe(false)
    expect(animationOpts({ animation: true }).animation).toBe(true)
  })

  /** 验证非法动画时长回退至 600ms。 */
  it('时长非法时走 600，不许被 Number() 化成 0 变瞬时', () => {
    expect(animationOpts({ animationDuration: null }).animationDuration).toBe(
      600,
    )
    expect(animationOpts({ animationDuration: -5 }).animationDuration).toBe(600)
    expect(animationOpts({ animationDuration: 0 }).animationDuration).toBe(0)
  })
})

/** 验证色板解析与回退规则。 */
describe('resolvePalette', () => {
  /** 验证逐行解析自定义色板变量。 */
  it('自定义色板逐行解析 var(--x)', () => {
    const resolve = vi.fn(() => 'red')
    const config = { palette: [{ color: 'var(--accent-primary)' }] }

    expect(resolvePalette(config, theme({ palette: ['t'] }), resolve)).toEqual([
      'red',
    ])
  })

  /** 验证自定义色板无有效颜色时回退主题色板。 */
  it('一行有效色都没有时回退主题色板', () => {
    const config = { palette: [{ color: '' }, {}, 'not a row'] }

    expect(resolvePalette(config, theme({ palette: ['t'] }), () => '')).toEqual(
      ['t'],
    )
  })

  /** 验证未配置色板时回退主题色板。 */
  it('没配色板时回退主题色板', () => {
    expect(resolvePalette({}, theme({ palette: ['t'] }), () => '')).toEqual([
      't',
    ])
  })
})

/** 验证透明背景常量值。 */
describe('TRANSPARENT_BG', () => {
  /** 验证图表默认背景色为透明。 */
  it('图表本体透明——卡片框背景由宿主提供', () => {
    expect(TRANSPARENT_BG).toEqual({ backgroundColor: 'transparent' })
  })
})
