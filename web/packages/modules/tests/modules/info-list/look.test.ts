/**
 * @fileoverview 验证 info-list 外观模型的范围夹紧、变量按需注入、列模板及样式表变量名双向一致。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  IL_VAR_NAMES,
  readListLook,
  type ListVars,
} from '../../../src/modules/info-list/look'
import { IL_BADGE_VAR_NAMES } from '../../../src/modules/info-list/rowAlarm'
import { IL_ROW_VAR_NAMES } from '../../../src/modules/info-list/rows'

// info-list 模块源码目录路径
const MODULE_DIR = join(
  process.cwd(),
  'packages',
  'modules',
  'src',
  'modules',
  'info-list',
)

const STYLE_BLOCK = /<style[^>]*>([\s\S]*?)<\/style>/g // 匹配 Vue style 块
const VAR_REFERENCE = /var\(\s*(--il-[a-z0-9-]+)/g // 匹配变量引用
const VAR_DECLARATION = /(--il-[a-z0-9-]+)\s*:/g // 匹配局部声明变量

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
 * 提取全部样式源码中匹配正则的首个捕获组名称并排序去重。
 * @param pattern 用于提取变量名的正则表达式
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

/** 提取样式表中引用的模块 CSS 变量名。 */
function referencedVars(): string[] {
  return namesMatching(VAR_REFERENCE)
}

/** 提取样式表内局部声明的模块 CSS 变量名。 */
function localVars(): string[] {
  return namesMatching(VAR_DECLARATION)
}

/**
 * 根据配置提取生成的 CSS 变量映射。
 * @param config 模块外观配置项
 */
function varsOf(config: Record<string, unknown>): ListVars {
  return readListLook(config).vars
}

/** 验证数值尺寸配置的范围夹紧与默认值回落。 */
describe('尺寸夹回清单声明的范围', () => {
  /** 验证负数和超界数值被夹回允许上下限。 */
  it('负数与超界都夹回去——负的内边距会让整条声明被浏览器丢掉', () => {
    const nums = readListLook({
      spacing: { padX: -8, padY: 999 },
      labelSize: 0,
      valueSize: 500,
      unitSize: 400,
      valueGlow: -3,
      meter: { height: 0, width: -20, glow: 99 },
    }).nums

    expect(nums.padX).toBe(0)
    expect(nums.padY).toBe(40)
    expect(nums.labelSize).toBe(8)
    expect(nums.valueSize).toBe(48)
    expect(nums.unitSize).toBe(32)
    expect(nums.valueGlow).toBe(0)
    expect(nums.meterHeight).toBe(1)
    expect(nums.meterWidth).toBe(0)
    expect(nums.meterGlow).toBe(24)
  })

  /** 验证非法数值类型与字符串数字回落到默认值。 */
  it('非数与带引号的数字都落回缺省——尺寸不吃字符串', () => {
    const nums = readListLook({
      labelSize: '20',
      valueSize: Number.NaN,
      spacing: 'nope',
    }).nums

    expect(nums.labelSize).toBe(13)
    expect(nums.valueSize).toBe(16)
    expect(nums.padX).toBe(6)
    expect(nums.rowPadY).toBe(6)
  })

  /** 验证空配置返回完整默认尺寸集合。 */
  it('一个键都没配时给的是一整套缺省', () => {
    const nums = readListLook({}).nums

    expect(nums).toEqual({
      padX: 6,
      padY: 4,
      rowPadX: 4,
      rowPadY: 6,
      labelSize: 13,
      valueSize: 16,
      valueGlow: 0,
      unitSize: 11,
      meterHeight: 4,
      meterWidth: 0,
      meterGlow: 6,
    })
  })
})

/** 验证可选样式变量仅在显式配置时注入。 */
describe('没配就不注入变量', () => {
  /** 验证读数颜色为空时不输出对应变量键。 */
  it('读数颜色留空时不写键，样式表才回落得到档位缺省', () => {
    expect(varsOf({})).not.toHaveProperty('--il-value-color')
    expect(varsOf({ valueColor: '   ' })).not.toHaveProperty('--il-value-color')
    expect(varsOf({ valueColor: 'var(--accent-primary)' })).toHaveProperty(
      '--il-value-color',
      'var(--accent-primary)',
    )
  })

  /** 验证辉光为零时不输出辉光变量键。 */
  it('辉光为 0 时不写键', () => {
    expect(varsOf({ valueGlow: 0 })).not.toHaveProperty('--il-value-glow')
    expect(varsOf({ valueGlow: 10 })).toHaveProperty('--il-value-glow', '10px')
  })

  /** 验证进度条颜色与辉光遵循按需注入规则。 */
  it('进度条颜色与辉光同一条口径', () => {
    expect(varsOf({ meter: { color: '', glow: 0 } })).not.toHaveProperty(
      '--dt-meter-color',
    )
    expect(varsOf({ meter: { color: '', glow: 0 } })).not.toHaveProperty(
      '--dt-meter-glow',
    )
    const filled = varsOf({ meter: { color: 'var(--state-info)', glow: 8 } })
    expect(filled['--dt-meter-color']).toBe('var(--state-info)')
    expect(filled['--dt-meter-glow']).toBe('8px')
  })

  /** 验证尺寸变量始终注入默认值。 */
  it('尺寸类变量一律注入，缺省也算一次显式选择', () => {
    const vars = varsOf({})

    expect(vars['--il-pad-x']).toBe('6px')
    expect(vars['--il-row-py']).toBe('6px')
    expect(vars['--il-value-size']).toBe('16px')
    expect(vars['--il-unit-size']).toBe('11px')
    expect(vars['--dt-meter-h']).toBe('4px')
  })

  /** 验证进度条宽度零值映射为铺满百分比。 */
  it('进度条宽度 0 = 铺满，非 0 才给定宽', () => {
    expect(varsOf({ meter: { width: 0 } })['--dt-meter-w']).toBe('100%')
    expect(varsOf({ meter: { width: 128 } })['--dt-meter-w']).toBe('128px')
  })
})

/** 验证行名称色调到主题颜色变量的映射。 */
describe('行名的文字层级', () => {
  /** 验证各色调档位及未知值回落对应的主题色变量。 */
  it('四档各自映到一个主题变量，认不出的落回次要', () => {
    expect(varsOf({ labelTone: 'title' })['--il-label-color']).toBe(
      'var(--text-title)',
    )
    expect(varsOf({ labelTone: 'primary' })['--il-label-color']).toBe(
      'var(--text-primary)',
    )
    expect(varsOf({ labelTone: 'muted' })['--il-label-color']).toBe(
      'var(--text-disabled)',
    )
    expect(varsOf({ labelTone: 'nope' })['--il-label-color']).toBe(
      'var(--text-secondary)',
    )
  })
})

/** 验证三列对齐布局的列模板与表头解析规则。 */
describe('三列档的列模板', () => {
  /** 验证单位列最大宽度随单位字号动态计算。 */
  it('单位列的上界跟着单位字号走，只此一份字符串', () => {
    expect(varsOf({ unitSize: 11 })['--il-cols-tpl']).toBe(
      'minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, 88px)',
    )
    expect(varsOf({ unitSize: 16 })['--il-cols-tpl']).toBe(
      'minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, 128px)',
    )
  })

  /** 验证表头仅在三列布局模式下启用。 */
  it('表头只在三列档才谈得上，段位编排档下一律不画', () => {
    const stacked = readListLook({
      rowLayout: 'stack',
      columnHeader: { show: true },
    })
    const columns = readListLook({
      rowLayout: 'columns',
      columnHeader: { show: true },
    })

    expect(stacked.header.show).toBe(false)
    expect(columns.header.show).toBe(true)
  })

  /** 验证空白表头文案回落到默认列标题。 */
  it('表头文案空白回落缺省，不留一条只有分隔线的空表头', () => {
    const header = readListLook({
      rowLayout: 'columns',
      columnHeader: { show: true, name: '  ', value: '当日', unit: '' },
    }).header

    expect(header.name).toBe('名称')
    expect(header.value).toBe('当日')
    expect(header.unit).toBe('单位')
  })
})

/** 验证外观档位到样式修饰类名的映射。 */
describe('一档一个修饰类', () => {
  /** 验证默认配置输出基础档位类名集合。 */
  it('八组档位各出一个类名，缺省也出', () => {
    expect(readListLook({}).classes).toEqual([
      'il--layout-stack',
      'il--shell-divider',
      'il--divider-dotted',
      'il--hover-none',
      'il--unit-attached',
      'il--badge-outline',
      'il--group-none',
    ])
  })

  /** 验证显式配置的档位均映射为对应修饰类名。 */
  it('配过的档位逐个落到类名上', () => {
    const classes = readListLook({
      rowLayout: 'columns',
      rowShell: 'accent',
      dividerStyle: 'dashed',
      hover: 'lift',
      unitPlace: 'column',
      badge: { style: 'solid' },
      grouping: 'tabs',
      meter: { dot: true },
    }).classes

    expect(classes).toEqual([
      'il--layout-columns',
      'il--shell-accent',
      'il--divider-dashed',
      'il--hover-lift',
      'il--unit-column',
      'il--badge-solid',
      'il--group-tabs',
      'il--meter-dot',
    ])
  })

  /** 验证未知档位值回落为默认类名。 */
  it('认不出的档位一律回落，不留一个没有样式的类名', () => {
    expect(
      readListLook({ rowShell: 'ghost', hover: 'spin' }).classes,
    ).toContain('il--shell-divider')
    expect(
      readListLook({ rowShell: 'ghost', hover: 'spin' }).classes,
    ).toContain('il--hover-none')
  })
})

/** 验证声明式行段位编排与前导/尾列解析规则。 */
describe('行的声明式编排', () => {
  /** 验证段位列表最多保留前三段。 */
  it('最多三段，多出来的整段不要', () => {
    const lines = readListLook({
      rowLines: [
        { left: 'label' },
        { left: 'value' },
        { left: 'sub' },
        { left: 'time' },
      ],
    }).lines

    expect(lines).toHaveLength(3)
    expect(lines.map((line) => line.left)).toEqual(['label', 'value', 'sub'])
  })

  /** 验证全空段位在解析结果中被剔除。 */
  it('四件全空的段不渲染——留着它就是一条撑高行高的空白', () => {
    const lines = readListLook({
      rowLines: [{ left: 'label' }, {}, { right: 'value' }],
    }).lines

    expect(lines).toHaveLength(2)
    expect(lines[1]?.right).toBe('value')
  })

  /** 验证相同内容的多段仍生成唯一键名。 */
  it('段的键带上位次与件名，两段同款也不撞', () => {
    const lines = readListLook({
      rowLines: [{ left: 'label' }, { left: 'label' }],
    }).lines

    expect(new Set(lines.map((line) => line.key)).size).toBe(2)
  })

  /** 验证未知段位元件名降级为空占位。 */
  it('认不出的件落成空，不会把整段吃掉', () => {
    const lines = readListLook({
      rowLines: [{ left: 'label', right: 'sparkline' }],
    }).lines

    expect(lines[0]?.left).toBe('label')
    expect(lines[0]?.right).toBe('none')
  })

  /** 验证缺省或非法段位配置返回空列表。 */
  it('没配段位时一段都不画', () => {
    expect(readListLook({}).lines).toEqual([])
    expect(readListLook({ rowLines: 'nope' }).lines).toEqual([])
  })

  /** 验证前导列与尾列仅接受各自允许的元件枚举。 */
  it('前导列与两个尾列只收各自那张表里的件', () => {
    const shape = readListLook({
      rowShape: { lead: 'badge', tail: 'value', tail2: 'time', extras: true },
    }).shape

    expect(shape).toEqual({
      lead: 'badge',
      tail: 'value',
      tail2: 'time',
      extras: true,
    })
    expect(
      readListLook({ rowShape: { lead: 'desc', tail: 'meter' } }).shape,
    ).toEqual({ lead: 'none', tail: 'none', tail2: 'none', extras: false })
  })
})

/** 验证进度条、徽章与分组配置的解析规则。 */
describe('进度件与徽章那两簇', () => {
  /** 验证两条进度条独立解析数据源和标签且默认显示百分比。 */
  it('百分比读数缺省是开着的，两条各自选源与小字', () => {
    const meter = readListLook({
      meter: {
        kind: 'bar',
        source: 'share',
        label: '占比',
        source2: 'aux2',
        label2: '液位',
        dot: true,
      },
    }).meter

    expect(meter.kind).toBe('bar')
    expect(meter.source).toBe('share')
    expect(meter.label).toBe('占比')
    expect(meter.source2).toBe('aux2')
    expect(meter.label2).toBe('液位')
    expect(meter.dot).toBe(true)
    expect(meter.showPercent).toBe(true)
  })

  /** 验证默认空配置关闭双进度条绘制。 */
  it('一个键都没配时两条都不画', () => {
    const meter = readListLook({}).meter

    expect(meter.kind).toBe('none')
    expect(meter.source).toBe('range')
    expect(meter.source2).toBe('none')
  })

  /** 验证徽章种类与样式分别独立回落默认值。 */
  it('徽章的种类与样式各自回落', () => {
    expect(readListLook({ badge: { kind: 'device' } }).badge).toEqual({
      kind: 'device',
      style: 'outline',
    })
    expect(readListLook({}).badge).toEqual({ kind: 'none', style: 'outline' })
  })

  /** 验证分组模式保留有效值并将非法值回落为无分组。 */
  it('分组档原样带出来，取值层要按它分段', () => {
    expect(readListLook({ grouping: 'section' }).grouping).toBe('section')
    expect(readListLook({ grouping: 'nope' }).grouping).toBe('none')
  })
})

/** 验证声明的 CSS 变量名集合与样式表引用集合双向一致。 */
describe('变量名与样式表双向吻合', () => {
  /** 验证样式源扫描能够覆盖多文件并提取到变量引用。 */
  it('扫描本身没有空转——四份样式源都扫到了，也真扫出了变量', () => {
    expect(styleSources().length).toBeGreaterThan(3)
    expect(referencedVars().length).toBeGreaterThan(0)
  })

  /** 验证全部已声明变量名均在样式表中被引用。 */
  it('声明的每个变量名都在样式表里被引用过', () => {
    const referenced = new Set(referencedVars())
    const declared = [
      ...IL_VAR_NAMES,
      ...IL_ROW_VAR_NAMES,
      ...IL_BADGE_VAR_NAMES,
    ]

    expect(declared.filter((name) => !referenced.has(name))).toEqual([])
  })

  /** 验证样式表中引用的变量名均在声明集合或局部别名中。 */
  it('样式表里引用的每个变量名要么由 look 注入，要么就在这份样式表里声明过', () => {
    const known = new Set<string>([
      ...IL_VAR_NAMES,
      ...IL_ROW_VAR_NAMES,
      ...IL_BADGE_VAR_NAMES,
      ...localVars(),
    ])

    expect(referencedVars().filter((name) => !known.has(name))).toEqual([])
  })

  /** 验证样式表内局部声明的变量别名列表符合预期。 */
  it('样式表里的别名真的只有那两个，别名不许悄悄替掉注入的变量', () => {
    expect(localVars()).toEqual(['--il-line-style'])
  })

  /** 验证声明的块级变量均包含在生成的变量对象中。 */
  it('块级变量真的全都摊在 vars 里，没有只声明不注入的', () => {
    const vars = varsOf({
      valueColor: 'var(--accent-primary)',
      valueGlow: 8,
      meter: { color: 'var(--state-info)', glow: 6 },
    })

    expect(IL_VAR_NAMES.filter((name) => vars[name] === undefined)).toEqual([])
  })
})
