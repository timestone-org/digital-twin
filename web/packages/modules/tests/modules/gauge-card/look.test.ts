/**
 * @fileoverview 验证仪表卡片外观模型、几何缺省、网格布局及样式变量契约。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { GC_ITEM_VAR_NAMES } from '../../../src/modules/gauge-card/gauges'
import {
  GAUGE_SIZE_BOUNDS,
  GC_VAR_NAMES,
  readColorStops,
  readGaugeLook,
  type GaugeVars,
} from '../../../src/modules/gauge-card/look'
import { GAUGE_SHAPE_THICKNESS } from '../../../src/modules/gauge-card/options'

// 仪表卡片模块源码目录
const MODULE_DIR = join(
  process.cwd(),
  'packages',
  'modules',
  'src',
  'modules',
  'gauge-card',
)

const STYLE_BLOCK = /<style[^>]*>([\s\S]*?)<\/style>/g // 组件样式块匹配正则
const VAR_REFERENCE = /var\(\s*(--gc-[a-z0-9-]+)/g // 样式变量引用匹配正则
const VAR_DECLARATION = /(--gc-[a-z0-9-]+)\s*:/g // 样式变量声明匹配正则

/** 收集模块目录下的全部样式源码文本。 */
function styleSources(): string[] {
  return readdirSync(MODULE_DIR)
    .filter((name) => name.endsWith('.scss') || name.endsWith('.vue'))
    .flatMap((name) => {
      const text = readFileSync(join(MODULE_DIR, name), 'utf8')
      if (name.endsWith('.scss')) return [text]
      return [...text.matchAll(STYLE_BLOCK)].map((match) => match[1] ?? '')
    })
}

/**
 * 提取全部样式源码中符合正则的变量名列表。
 * @param pattern 变量名匹配正则
 */
function namesMatching(pattern: RegExp): string[] {
  const found = new Set<string>()
  for (const source of styleSources()) {
    for (const match of source.matchAll(pattern)) {
      const name = match[1]
      if (name !== undefined) found.add(name)
    }
  }
  return [...found].sort()
}

/** 提取样式中被引用到的模块变量名。 */
function referencedVars(): string[] {
  return namesMatching(VAR_REFERENCE)
}

/** 提取样式中自行声明的局部变量名。 */
function localVars(): string[] {
  return namesMatching(VAR_DECLARATION)
}

/**
 * 读取指定配置计算得到的样式变量映射。
 * @param config 仪表卡片配置对象
 */
function varsOf(config: Record<string, unknown>): GaugeVars {
  return readGaugeLook(config).vars
}

/** 构造覆盖全部可注入样式变量的配置样例集合。 */
function fullConfigs(): Record<string, unknown>[] {
  const common = {
    valueSize: 26,
    valueGlow: 8,
    valueColor: 'var(--accent-secondary)',
    fillColor: 'var(--state-success)',
    trackColor: 'var(--surface-sunken)',
    unitSize: 11,
    labelSize: 14,
    tickSize: 12,
    geometry: { tankWidth: 60, tubeWidth: 16, bulbSize: 30 },
  }
  return [
    { ...common, shape: 'tank' },
    { ...common, shape: 'track' },
  ]
}

/** 校验数值尺寸参数的范围收敛与缺省回落。 */
describe('尺寸夹回清单声明的范围', () => {
  /** 确认负值与越界数值被夹回声明上下界。 */
  it('负数与超界都夹回去——负的内边距会让整条声明被浏览器丢掉', () => {
    const nums = readGaugeLook({
      gap: -8,
      padX: 999,
      padY: -1,
      valueSize: 900,
      valueGlow: -3,
      unitSize: 400,
      labelSize: 0,
      tickSize: 99,
    }).nums

    expect(nums).toEqual({
      gap: 0,
      padX: 40,
      padY: 0,
      valueSize: 200,
      valueGlow: 0,
      unitSize: 32,
      labelSize: 8,
      tickSize: 20,
    })
  })

  /** 确认非法数值回落到各自缺省值。 */
  it('非数与数字字符串一律回落缺省，不把 NaN 摊进 px 串', () => {
    const nums = readGaugeLook({
      gap: Number.NaN,
      padX: '20',
      unitSize: null,
      labelSize: undefined,
      tickSize: 'x',
    }).nums

    expect(nums.gap).toBe(10)
    expect(nums.padX).toBe(10)
    expect(nums.unitSize).toBe(12)
    expect(nums.labelSize).toBe(12)
    expect(nums.tickSize).toBe(10)
  })
})

/** 校验五档几何形态的默认尺寸与范围约束。 */
describe('五档几何各自的缺省', () => {
  /** 确认厚度为哨兵值时按几何档位选取默认厚度。 */
  it('厚度留空时随形状，储罐与温度计恒零——那两档不吃厚度', () => {
    const byShape = Object.keys(GAUGE_SHAPE_THICKNESS).map((shape) => [
      shape,
      readGaugeLook({ shape, geometry: { thickness: 0 } }).geometry.thickness,
    ])

    expect(Object.fromEntries(byShape)).toEqual(GAUGE_SHAPE_THICKNESS)
  })

  /** 确认显式厚度按区间钳制且非法值回落默认。 */
  it('配了厚度就夹进区间，负数与非数当作留空', () => {
    expect(
      readGaugeLook({ shape: 'arc', geometry: { thickness: 99 } }).geometry
        .thickness,
    ).toBe(24)
    expect(
      readGaugeLook({ shape: 'linear', geometry: { thickness: -4 } }).geometry
        .thickness,
    ).toBe(12)
    expect(
      readGaugeLook({ shape: 'track', geometry: { thickness: Number.NaN } })
        .geometry.thickness,
    ).toBe(18)
  })

  /** 确认弧张角按区间钳制且非数回落默认角度。 */
  it('张角夹进区间，非数回落 270 度', () => {
    expect(readGaugeLook({ geometry: { arcSpan: 20 } }).geometry.arcSpan).toBe(
      180,
    )
    expect(readGaugeLook({ geometry: { arcSpan: 999 } }).geometry.arcSpan).toBe(
      360,
    )
    expect(readGaugeLook({ geometry: { arcSpan: 'x' } }).geometry.arcSpan).toBe(
      270,
    )
  })

  /** 确认罐宽、管宽与球径按各自边界钳制并保留默认值。 */
  it('罐宽、管宽与球径各按自己那条区间夹，缺省逐字取自参考仓', () => {
    const wide = readGaugeLook({
      geometry: { tankWidth: 999, tubeWidth: 0, bulbSize: -1 },
    }).geometry

    expect(wide.tankWidth).toBe(GAUGE_SIZE_BOUNDS.tankWidth.max)
    expect(wide.tubeWidth).toBe(GAUGE_SIZE_BOUNDS.tubeWidth.min)
    expect(wide.bulbSize).toBe(GAUGE_SIZE_BOUNDS.bulbSize.min)
    expect(readGaugeLook({}).geometry).toMatchObject({
      tankWidth: 56,
      tubeWidth: 14,
      bulbSize: 26,
    })
  })

  /** 确认弧路径随厚度参数变化。 */
  it('弧的整条 d 跟着厚度与张角走，模板不必自己算', () => {
    const thin = readGaugeLook({ geometry: { thickness: 2 } }).geometry.arcPath
    const thick = readGaugeLook({ geometry: { thickness: 24 } }).geometry
      .arcPath

    expect(thin.startsWith('M ')).toBe(true)
    expect(thin).not.toBe(thick)
  })
})

/** 校验未配置项不注入对应样式变量的行为。 */
describe('没配就不注入变量', () => {
  /** 确认空颜色配置不写入颜色变量。 */
  it('三个颜色留空时一个键都不写——注入了就落不回样式表里那档缺省', () => {
    const vars = varsOf({ fillColor: '', trackColor: '', valueColor: '  ' })

    expect(vars['--gc-fill-color']).toBeUndefined()
    expect(vars['--gc-track-color']).toBeUndefined()
    expect(vars['--gc-value-color']).toBeUndefined()
  })

  /** 确认零值字号与辉光不写入样式变量。 */
  it('读数字号与辉光取零时不写键，交给样式表里那条自适应', () => {
    const vars = varsOf({ valueSize: 0, valueGlow: 0 })

    expect(vars['--gc-value-size']).toBeUndefined()
    expect(vars['--gc-value-glow']).toBeUndefined()
    expect(varsOf({ valueSize: 30, valueGlow: 6 })['--gc-value-size']).toBe(
      '30px',
    )
  })

  /** 确认不支持厚度的几何不注入厚度变量。 */
  it('不吃厚度的两档不写厚度键，写了零就再也回落不到档位缺省', () => {
    expect(varsOf({ shape: 'tank' })['--gc-thickness']).toBeUndefined()
    expect(varsOf({ shape: 'linear' })['--gc-thickness']).toBe('12px')
  })

  /** 确认描边变量仅在储罐几何下注入。 */
  it('居中读数的描边只有储罐那一档注入，这是有意的偏离而不是漏配', () => {
    expect(varsOf({ shape: 'tank' })['--gc-outline']).toContain(
      'var(--surface-sunken)',
    )
    expect(varsOf({ shape: 'arc' })['--gc-outline']).toBeUndefined()
    expect(varsOf({ shape: 'thermometer' })['--gc-outline']).toBeUndefined()
  })

  /** 确认标签色调映射为对应颜色变量且未知值回落默认。 */
  it('标签层级换的是颜色变量，不是一个类名', () => {
    expect(varsOf({ labelTone: 'title' })['--gc-label-color']).toBe(
      'var(--text-title)',
    )
    expect(varsOf({ labelTone: '不存在' })['--gc-label-color']).toBe(
      'var(--text-secondary)',
    )
  })
})

/** 校验外观配置生成的修饰类名集合。 */
describe('档位修饰类', () => {
  /** 确认各外观选项生成对应的修饰类名。 */
  it('六组档位各挂一个类，认不出的取值回落缺省档', () => {
    const classes = readGaugeLook({
      shape: 'tank',
      fillStyle: 'gradient',
      readoutPlace: 'below',
      unitPlace: 'attached',
      layout: 'grid',
    }).classes

    expect(classes).toEqual([
      'gc--layout-grid',
      'gc--shape-tank',
      'gc--fill-gradient',
      'gc--ind-fill',
      'gc--read-below',
      'gc--unit-attached',
    ])
  })

  /** 确认未知档位值回落到默认修饰类名。 */
  it('认不出的档位一律回落，不拼出一个样式表里没有的类', () => {
    expect(readGaugeLook({ shape: 'donut', fillStyle: 3 }).classes).toContain(
      'gc--shape-arc',
    )
    expect(readGaugeLook({ shape: 'donut', fillStyle: 3 }).classes).toContain(
      'gc--fill-solid',
    )
  })
})

/** 校验自动排布模式依据仪表数量的收敛规则。 */
describe('auto 排布按仪表个数收敛', () => {
  /** 确认自动模式下单项铺满、多项切换为网格。 */
  it('只有一个仪表时铺满，多个走网格', () => {
    expect(readGaugeLook({ layout: 'auto' }, 1).layout).toBe('single')
    expect(readGaugeLook({ layout: 'auto' }, 3).layout).toBe('grid')
  })

  /** 确认显式排布模式不受仪表数量影响。 */
  it('显式选了档就不看个数', () => {
    expect(readGaugeLook({ layout: 'grid' }, 1).layout).toBe('grid')
    expect(readGaugeLook({ layout: 'single' }, 9).layout).toBe('single')
  })
})

/** 校验外层网格样式的列模板与间距计算。 */
describe('外层网格', () => {
  /** 确认仅字符串列数命中白名单且非法值回落自适应。 */
  it('列数是字符串档：数字 3 判不中白名单，静默回落自适应', () => {
    expect(
      readGaugeLook({ layout: 'grid', columns: '3' }).gridStyle
        .gridTemplateColumns,
    ).toBe('repeat(3, minmax(0, 1fr))')
    expect(
      readGaugeLook({ layout: 'grid', columns: 3 }).gridStyle
        .gridTemplateColumns,
    ).toBe('repeat(auto-fit, minmax(120px, 1fr))')
  })

  /** 确认铺满模式固定输出单列网格模板。 */
  it('铺满档不看列数，整块就一列', () => {
    expect(
      readGaugeLook({ layout: 'single', columns: '4' }).gridStyle
        .gridTemplateColumns,
    ).toBe('minmax(0, 1fr)')
  })

  /** 确认间距与内边距正确写入网格样式对象。 */
  it('仪表间距与整块内边距摊进网格，不另开变量', () => {
    const style = readGaugeLook({
      layout: 'grid',
      gap: 4,
      padX: 8,
      padY: 2,
    }).gridStyle

    expect(style.gap).toBe('4px')
    expect(style.padding).toBe('2px 8px')
    expect(style.gridAutoRows).toBe('minmax(0, 1fr)')
  })
})

/** 校验声明的样式变量与样式引用双向一致。 */
describe('变量名与样式表双向吻合', () => {
  /** 确认样式源码及变量引用扫描结果非空。 */
  it('扫描本身没有空转——样式源都扫到了，也真扫出了变量', () => {
    expect(styleSources().length).toBeGreaterThan(0)
    expect(referencedVars().length).toBeGreaterThan(0)
  })

  /** 确认所有声明的样式变量均被样式表引用。 */
  it('声明的每个变量名都在样式表里被引用过', () => {
    const referenced = new Set(referencedVars())
    const declared = [...GC_VAR_NAMES, ...GC_ITEM_VAR_NAMES]

    expect(declared.filter((name) => !referenced.has(name))).toEqual([])
  })

  /** 确认样式表引用的每个变量均已声明或局部定义。 */
  it('样式表里引用的每个变量名要么由取值层注入，要么就在这份样式表里声明过', () => {
    const known = new Set<string>([
      ...GC_VAR_NAMES,
      ...GC_ITEM_VAR_NAMES,
      ...localVars(),
    ])

    expect(referencedVars().filter((name) => !known.has(name))).toEqual([])
  })

  /** 确认样式表内局部变量集合严格匹配预期三项。 */
  it('样式表里的局部变量只有这三项，不许悄悄替掉注入变量', () => {
    expect(localVars()).toEqual([
      '--gc-current-stop',
      '--gc-read-color',
      '--gc-tone',
    ])
  })

  /** 确认所有块级变量都能由全量配置实际注入。 */
  it('块级变量真的全都摊在 vars 里，没有只声明不注入的', () => {
    const injected = new Set(
      fullConfigs().flatMap((config) => Object.keys(varsOf(config))),
    )

    expect(GC_VAR_NAMES.filter((name) => !injected.has(name))).toEqual([])
  })
})

/** 校验读数辉光配色比例。 */
describe('读数辉光对回参考仓', () => {
  /** 确认辉光配色基于当前文字色半透明混合。 */
  it('辉光色压到读数色的一半，不是整条 currentcolor', () => {
    const glow = styleSources()
      .join('\n')
      .match(/0 0 var\(--gc-value-glow[^,]*,[^;]*/)

    expect(glow?.[0]).toContain('color-mix(in srgb, currentcolor 50%')
  })
})

/** 校验自定义色标解析、排序与过滤逻辑。 */
describe('自定义色标怎么读', () => {
  /** 确认色标按位置排序且位置值钳制到 0 到 100。 */
  it('按位置排好序，位置钳进 0–100', () => {
    expect(
      readColorStops([
        { at: 200, color: 'var(--a)' },
        { at: -50, color: 'var(--b)' },
      ]),
    ).toEqual([
      { at: 0, color: 'var(--b)' },
      { at: 100, color: 'var(--a)' },
    ])
  })

  /** 确认缺失颜色的色标项被过滤。 */
  it('没填颜色的行直接丢掉', () => {
    expect(
      readColorStops([
        { at: 0, color: 'var(--a)' },
        { at: 50, color: '  ' },
        { at: 100, color: 'var(--b)' },
      ]).map((one) => one.at),
    ).toEqual([0, 100])
  })

  /** 确认有效色标不足两项或输入非法时返回空数组。 */
  it('不足两档时返回空表，让画法退回缺省色标', () => {
    expect(readColorStops([{ at: 0, color: 'var(--a)' }])).toEqual([])
    expect(
      readColorStops([
        { at: 0, color: '' },
        { at: 9, color: '' },
      ]),
    ).toEqual([])
    expect(readColorStops(undefined)).toEqual([])
    expect(readColorStops('不是数组')).toEqual([])
  })

  /** 确认未填写位置字段的色标默认位于起点 0。 */
  it('没写位置的行落在 0', () => {
    expect(
      readColorStops([{ color: 'var(--a)' }, { at: 60, color: 'var(--b)' }])[0],
    ).toEqual({ at: 0, color: 'var(--a)' })
  })
})
