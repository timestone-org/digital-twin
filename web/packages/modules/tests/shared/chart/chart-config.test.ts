/** @fileoverview 验证图表配置表单字段工厂的默认值、显隐条件、字段顺序与栅格跨列契约。 */
import type { ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  GROUP,
  animationFields,
  axisIntervalFields,
  cartesianAxisFields,
  chartFontFields,
  chartStyleField,
  dataLabelFields,
  dataZoomFields,
  gradientFields,
  legendFields,
  markLineFields,
  paletteOverrideField,
  symbolFields,
  titleField,
  tooltipFields,
  unitPrecisionFields,
} from '../../../src/shared/chart/chart-config'

const WHEN = { key: 'chartStyle', in: ['line'] } // 测试用字段显示条件

// 占整行的字段类型集合
const WIDE_FIELD_TYPES = new Set<ConfigField['type']>([
  'array',
  'object',
  'textarea',
  'image',
  'json',
  'font',
  'style',
  'dashboard-ref',
  'report-template',
])

// 全部工厂产出的顶层字段集合
const ALL_TOP_FIELDS: readonly ConfigField[] = [
  ...titleField(),
  ...chartStyleField([{ value: 'line', label: '折线' }]),
  ...legendFields(),
  ...tooltipFields(),
  ...dataLabelFields(),
  ...cartesianAxisFields(),
  ...unitPrecisionFields(),
  ...dataZoomFields(),
  ...animationFields(),
  ...paletteOverrideField(),
  ...gradientFields(),
  ...markLineFields(),
  ...axisIntervalFields(),
  ...symbolFields(),
  ...chartFontFields(),
]

/**
 * 提取字段定义列表中的键名序列。
 * @param fields 字段定义列表
 */
function keysOf(fields: readonly ConfigField[]): string[] {
  return fields.map((field) => field.key)
}

/**
 * 按键名查找字段定义，缺失时抛出错误。
 * @param fields 字段定义列表
 * @param key 目标字段键名
 */
function byKey(fields: readonly ConfigField[], key: string): ConfigField {
  const found = fields.find((field) => field.key === key)
  if (!found) throw new Error(`没有产出 ${key} 字段`)
  return found
}

/** 验证标题字段工厂的默认配置与覆盖能力。 */
describe('titleField', () => {
  /** 验证标题字段分组与默认属性。 */
  it('落在数据分段，缺省空串', () => {
    const [field] = titleField()

    expect(field).toMatchObject({
      key: 'title',
      type: 'string',
      default: '',
      group: GROUP.data,
      placeholder: '留空隐藏标题栏',
    })
  })

  /** 验证标题字段支持自定义占位文案。 */
  it('占位文案可覆盖', () => {
    expect(titleField({ placeholder: '大屏名' })[0]?.placeholder).toBe('大屏名')
  })
})

/** 验证图表样式选择字段工厂契约。 */
describe('chartStyleField', () => {
  /** 验证字段键名与样式分组固定。 */
  it('固定落在 chartStyle 键与样式分段', () => {
    const [field] = chartStyleField([{ value: 'line', label: '折线' }])

    expect(field).toMatchObject({ key: 'chartStyle', group: GROUP.style })
  })

  /** 验证未指定默认值时选取首个选项。 */
  it('不给缺省时取第一项', () => {
    const [field] = chartStyleField([
      { value: 'line', label: '折线' },
      { value: 'bar', label: '柱状' },
    ])

    expect(field?.default).toBe('line')
  })

  /** 验证显式指定的默认值生效。 */
  it('给了缺省以它为准', () => {
    const [field] = chartStyleField([{ value: 'line', label: '折线' }], 'bar')

    expect(field?.default).toBe('bar')
  })
})

/** 验证开关类配置字段的默认值契约。 */
describe('开关类字段的缺省', () => {
  /** 验证图例开关默认关闭并支持覆盖。 */
  it('图例缺省关——存量大屏不该突然多出一块图例', () => {
    expect(legendFields()[0]?.default).toBe(false)
    expect(legendFields({ default: true })[0]?.default).toBe(true)
  })

  /** 验证提示框开关默认开启并位于交互分组。 */
  it('提示框缺省开', () => {
    expect(tooltipFields()[0]).toMatchObject({
      key: 'showTooltip',
      default: true,
      group: GROUP.interaction,
    })
  })

  /** 验证数值标签开关默认开启并支持覆盖。 */
  it('数值标签缺省开', () => {
    expect(dataLabelFields()[0]?.default).toBe(true)
    expect(dataLabelFields({ default: false })[0]?.default).toBe(false)
  })

  /** 验证缩放条开关默认关闭。 */
  it('缩放条缺省关', () => {
    expect(dataZoomFields()[0]).toMatchObject({
      key: 'showDataZoom',
      default: false,
    })
  })
})

/** 验证字段显示条件属性的生成规则。 */
describe('when 的写法', () => {
  /** 验证未传入条件时省略 when 键。 */
  it('没有条件时不写这个键', () => {
    expect('when' in (legendFields()[0] ?? {})).toBe(false)
    expect('when' in (tooltipFields()[0] ?? {})).toBe(false)
    expect('when' in (paletteOverrideField()[0] ?? {})).toBe(false)
  })

  /** 验证传入条件时应用到全部产出字段。 */
  it('给了条件就逐个字段挂上', () => {
    const fields = cartesianAxisFields({ when: WHEN })

    expect(fields.every((field) => field.when === WHEN)).toBe(true)
  })
})

/** 验证单位与小数位字段工厂契约。 */
describe('unitPrecisionFields', () => {
  /** 验证小数位字段范围约束在 0 至 6。 */
  it('小数位钳在面板契约的 [0,6] 上', () => {
    const precision = byKey(unitPrecisionFields(), 'precision')

    expect(precision).toMatchObject({ min: 0, max: 6, step: 1 })
  })

  /** 验证单位字段默认空字符串。 */
  it('单位缺省空串', () => {
    expect(byKey(unitPrecisionFields(), 'unit').default).toBe('')
  })
})

/** 验证动画字段工厂契约。 */
describe('animationFields', () => {
  /** 验证默认产出动画开关及受其控制的时长字段。 */
  it('缺省关，并附一个只在开了动画时可见的时长字段', () => {
    const fields = animationFields()

    expect(keysOf(fields)).toEqual(['animation', 'animationDuration'])
    expect(byKey(fields, 'animation').default).toBe(false)
    expect(byKey(fields, 'animationDuration')).toMatchObject({
      default: 600,
      when: { key: 'animation', in: [true] },
    })
  })

  /** 验证禁用时长配置时仅输出动画开关。 */
  it('宿主自己定时长时只出开关，免得面板上摆个配了没反应的旋钮', () => {
    expect(keysOf(animationFields({ duration: false }))).toEqual(['animation'])
  })
})

/** 验证自定义色板覆盖字段工厂契约。 */
describe('paletteOverrideField', () => {
  /** 验证色板字段默认空数组且子项为单个颜色字段。 */
  it('缺省空数组，每行只有一个颜色子字段', () => {
    const [field] = paletteOverrideField()

    expect(field).toMatchObject({ key: 'palette', type: 'array', default: [] })
    expect(field?.itemSchema).toEqual([
      { key: 'color', label: '颜色', type: 'color' },
    ])
  })
})

/** 验证渐变配置字段工厂契约。 */
describe('gradientFields', () => {
  /** 验证默认按 area 前缀产出固定顺序的四项字段。 */
  it('缺省按 area 前缀产出四项，顺序固定', () => {
    expect(keysOf(gradientFields())).toEqual([
      'areaGradient',
      'areaGradientTo',
      'areaTopAlpha',
      'areaOpacity',
    ])
  })

  /** 验证支持自定义前缀与标签且空前缀使用裸键名。 */
  it('前缀与标签可换，空前缀产出裸 key', () => {
    const bar = gradientFields({ prefix: 'bar', label: '柱体' })

    expect(keysOf(bar)).toContain('barGradient')
    expect(byKey(bar, 'barGradient').label).toBe('柱体渐变')
    expect(keysOf(gradientFields({ prefix: '' }))).toContain('gradient')
  })

  /** 验证 include 参数仅筛选渐变字段而不改变输出顺序。 */
  it('include 只裁剪、不改顺序', () => {
    const fields = gradientFields({ include: ['opacity', 'gradient'] })

    expect(keysOf(fields)).toEqual(['areaGradient', 'areaOpacity'])
  })

  /** 验证渐变各字段的默认开关、末端色与透明度。 */
  it('缺省渐变关、末端色留空、透明度两档各有定值', () => {
    const fields = gradientFields()

    expect(byKey(fields, 'areaGradient').default).toBe(false)
    expect(byKey(fields, 'areaGradientTo').default).toBe('')
    expect(byKey(fields, 'areaTopAlpha').default).toBe(0.3)
    expect(byKey(fields, 'areaOpacity').default).toBe(0.18)
  })

  /** 验证渐变末端色与起始透明度按依赖条件控制显隐。 */
  it('渐变末端色与起始透明度只在启用渐变时出现', () => {
    const fields = gradientFields({
      when: { key: 'chartStyle', in: ['area'] },
    })

    expect(byKey(fields, 'areaGradient').when).toEqual({
      key: 'chartStyle',
      in: ['area'],
    })
    expect(byKey(fields, 'areaGradientTo').when).toEqual({
      key: 'areaGradient',
      in: [true],
    })
    expect(byKey(fields, 'areaTopAlpha').when).toEqual({
      key: 'areaGradientTo',
      in: ['', null],
    })
    const bar = gradientFields({ prefix: 'bar' })
    expect(byKey(bar, 'barTopAlpha').when).toEqual({
      key: 'barGradientTo',
      in: ['', null],
    })
    expect(byKey(fields, 'areaOpacity').when).toEqual({
      key: 'chartStyle',
      in: ['area'],
    })
  })

  /** 验证支持覆盖两档透明度默认值。 */
  it('两档透明度的缺省可逐族覆盖', () => {
    const fields = gradientFields({ topAlpha: 0.25, opacity: 0.35 })

    expect(byKey(fields, 'areaTopAlpha').default).toBe(0.25)
    expect(byKey(fields, 'areaOpacity').default).toBe(0.35)
  })

  /** 验证单次覆盖不会影响后续默认调用。 */
  it('覆盖某一族的缺省不会串到下一次调用', () => {
    gradientFields({ topAlpha: 0.9 })

    expect(byKey(gradientFields(), 'areaTopAlpha').default).toBe(0.3)
  })
})

/** 验证参考线配置字段工厂契约。 */
describe('markLineFields', () => {
  /** 验证参考线默认空数组并配置行标题键。 */
  it('缺省不画任何参考线，行标题取文字列', () => {
    const [field] = markLineFields()

    expect(field).toMatchObject({
      key: 'refLines',
      type: 'array',
      default: [],
      group: GROUP.refLine,
      itemLabelKey: 'label',
    })
  })

  /** 验证参考线子字段集合与期望键名一致。 */
  it('行内字段与 markLineRef 的入参一一对应', () => {
    const [field] = markLineFields()

    expect(keysOf(field?.itemSchema ?? [])).toEqual([
      'value',
      'label',
      'color',
      'lineType',
      'fontSize',
    ])
  })

  /** 验证参考线线型默认虚线。 */
  it('线型缺省虚线，与数据线区分得开', () => {
    const [field] = markLineFields()
    const lineType = byKey(field?.itemSchema ?? [], 'lineType')

    expect(lineType.default).toBe('dashed')
  })
})

/** 验证坐标轴间隔与留白字段工厂契约。 */
describe('axisIntervalFields', () => {
  /** 验证类目标签间隔采用字符串类型。 */
  it('类目标签间隔是 string——数字控件分不出「留空」与「0」', () => {
    const interval = byKey(axisIntervalFields(), 'xLabelInterval')

    expect(interval).toMatchObject({ type: 'string', default: '' })
  })

  /** 验证值轴缩放与类目轴留白默认值及覆盖行为。 */
  it('缺省值轴从 0 起、类目轴两端留白，两者都可覆盖', () => {
    expect(byKey(axisIntervalFields(), 'yScale').default).toBe(false)
    expect(byKey(axisIntervalFields(), 'boundaryGap').default).toBe(true)

    const folded = axisIntervalFields({ boundaryGap: false, yScale: true })

    expect(byKey(folded, 'boundaryGap').default).toBe(false)
    expect(byKey(folded, 'yScale').default).toBe(true)
  })
})

/** 验证数据点标记字段工厂契约。 */
describe('symbolFields', () => {
  /** 验证默认显示数据点且大小为 6。 */
  it('缺省显示数据点、大小 6', () => {
    expect(byKey(symbolFields(), 'showSymbol').default).toBe(true)
    expect(byKey(symbolFields(), 'symbolSize').default).toBe(6)
  })

  /** 验证数据点大小默认依赖显示数据点开关。 */
  it('点大小缺省绑在「显示数据点」上', () => {
    expect(byKey(symbolFields(), 'symbolSize').when).toEqual({
      key: 'showSymbol',
      in: [true],
    })
  })

  /** 验证显式传入显示条件时覆盖默认依赖。 */
  it('调用方给了条件就以它为准——when 只支持单条件', () => {
    expect(byKey(symbolFields({ when: WHEN }), 'symbolSize').when).toBe(WHEN)
  })
})

/** 验证图表字体与字号字段工厂契约。 */
describe('chartFontFields', () => {
  /** 验证默认产出固定顺序的七项字体字号字段。 */
  it('缺省产出全部七项，顺序固定', () => {
    expect(keysOf(chartFontFields())).toEqual([
      'axisLabelFontSize',
      'axisNameFontSize',
      'legendFontSize',
      'tooltipFontSize',
      'labelFontSize',
      'labelFontFamily',
      'labelColor',
    ])
  })

  /** 验证 include 参数筛选字体字段时保持原顺序。 */
  it('include 只裁剪、不改顺序', () => {
    const fields = chartFontFields({
      include: ['labelColor', 'legendFontSize'],
    })

    expect(keysOf(fields)).toEqual(['legendFontSize', 'labelColor'])
  })

  /** 验证各字体字号字段的默认值。 */
  it('字号缺省逐项对齐 chartKit 里的取值', () => {
    const fields = chartFontFields()

    expect(byKey(fields, 'axisLabelFontSize').default).toBe(11)
    expect(byKey(fields, 'axisNameFontSize').default).toBe(11)
    expect(byKey(fields, 'legendFontSize').default).toBe(11)
    expect(byKey(fields, 'tooltipFontSize').default).toBe(12)
    expect(byKey(fields, 'labelFontSize').default).toBe(11)
  })

  /** 验证字体选项列表包含预期字体档位。 */
  it('字体档位与仓里真有的字体 token 对齐', () => {
    const family = byKey(chartFontFields(), 'labelFontFamily')

    expect(family.default).toBe('sans')
    expect(family.options?.map((option) => option.value)).toEqual([
      'sans',
      'display',
      'mono',
    ])
  })

  /** 验证附加显示条件不会修改基础字段模板。 */
  it('挂条件时不改动模板本身', () => {
    chartFontFields({ when: WHEN })

    const fields = chartFontFields()
    expect(byKey(fields, 'labelColor').when).toEqual({
      key: 'showValueLabel',
      in: [true],
    })
    expect(byKey(fields, 'legendFontSize').when).toEqual({
      key: 'showLegend',
      in: [true],
    })
    expect(byKey(fields, 'tooltipFontSize').when).toEqual({
      key: 'showTooltip',
      in: [true],
    })
  })
})

/** 验证配置字段两列栅格 span 声明契约。 */
describe('两列栅格的 span', () => {
  /** 验证所有非整行顶层字段均显式声明 span。 */
  it('紧凑控件逐个显式声明了 span，与清单侧那条闸门同口径', () => {
    const offenders = ALL_TOP_FIELDS.filter(
      (field) => !WIDE_FIELD_TYPES.has(field.type) && field.span === undefined,
    ).map((field) => `${field.key}(${field.type})`)

    expect(offenders).toEqual([])
  })

  /** 验证标题占整行且成对字段占半行。 */
  it('标题独占一行，成对出现的旋钮并排半行', () => {
    expect(byKey(titleField(), 'title').span).toBe('full')
    expect(byKey(unitPrecisionFields(), 'unit').span).toBe('half')
    expect(byKey(unitPrecisionFields(), 'precision').span).toBe('half')
    expect(byKey(cartesianAxisFields(), 'xAxisName').span).toBe('half')
    expect(byKey(cartesianAxisFields(), 'yAxisName').span).toBe('half')
    expect(byKey(animationFields(), 'animation').span).toBe('half')
    expect(byKey(animationFields(), 'animationDuration').span).toBe('half')
    expect(byKey(symbolFields(), 'showSymbol').span).toBe('half')
    expect(byKey(symbolFields(), 'symbolSize').span).toBe('half')
  })

  /** 验证筛选与附加条件不会丢失模板字段的 span 属性。 */
  it('模板产出的那两批也带着 span，裁剪与挂条件都不冲掉它', () => {
    const gradient = gradientFields({ prefix: 'bar', include: ['gradient'] })
    const fonts = chartFontFields({ when: WHEN, include: ['labelColor'] })

    expect(gradient.every((field) => field.span === 'half')).toBe(true)
    expect(fonts.every((field) => field.span === 'half')).toBe(true)
  })
})
