/**
 * @fileoverview 验证信息卡片外观预设的数据契约，包括标识集合、键完整性、枚举合法性、对象簇键序与主题色引用规则。
 */
import type { ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/info-card/manifest'
import { INFO_CARD_PRESETS } from '../../../src/modules/info-card/presets'

const SCHEMA = manifest.configSchema // 信息卡片顶层配置字段清单
const TOP_KEYS = new Set(SCHEMA.map((field) => field.key)) // 顶层字段键集合
const CONTENT_KEYS = manifest.contentKeys ?? [] // 清单声明的内容字段键列表
// 观感类对象簇顶层字段列表
const APPEARANCE_OBJECT_FIELDS = SCHEMA.filter(
  (field) => field.type === 'object' && !CONTENT_KEYS.includes(field.key),
)

/**
 * 将未知值收敛为普通对象记录。
 * @param value 待转换值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值收敛为数组。
 * @param value 待转换值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 提取配置字段的枚举选项值列表。
 * @param field 配置字段
 */
function optionValues(field: ConfigField): unknown[] {
  return (field.options ?? []).map((option) => option.value)
}

/**
 * 按标识读取预设配置对象。
 * @param id 预设 id
 */
function configOf(id: string): Record<string, unknown> {
  return INFO_CARD_PRESETS.find((preset) => preset.id === id)?.config ?? {}
}

/**
 * 收集记录中不在对应枚举字段选项范围内的取值。
 * @param fields 当前层级字段定义列表
 * @param record 待校验配置记录
 * @param at 当前路径前缀
 */
function strayEnums(
  fields: readonly ConfigField[],
  record: Record<string, unknown>,
  at: string,
): string[] {
  const found: string[] = []
  for (const [key, value] of Object.entries(record)) {
    const field = fields.find((item) => item.key === key)
    if (field === undefined) continue
    if (field.type === 'enum' && !optionValues(field).includes(value)) {
      found.push(`${at}.${key}=${String(value)}`)
    }
    found.push(...strayNested(field, value, `${at}.${key}`))
  }
  return found
}

/**
 * 递归校验嵌套对象或数组字段中的枚举取值。
 * @param field 父配置字段定义
 * @param value 字段值
 * @param at 当前路径前缀
 */
function strayNested(field: ConfigField, value: unknown, at: string): string[] {
  if (field.fields !== undefined) {
    return strayEnums(field.fields, asRecord(value), at)
  }
  const rows = field.itemSchema
  if (rows === undefined) return []
  return asArray(value).flatMap((row, index) =>
    strayEnums(rows, asRecord(row), `${at}[${index}]`),
  )
}

/**
 * 递归收集配置对象中全部颜色字段路径与取值。
 * @param value 待扫描值
 * @param at 当前路径前缀
 */
function colorsIn(value: unknown, at: string): { at: string; color: string }[] {
  if (Array.isArray(value)) {
    return value.flatMap((row, index) => colorsIn(row, `${at}[${index}]`))
  }
  const record = asRecord(value)
  return Object.entries(record).flatMap(([key, child]) =>
    typeof child === 'string' && /color$/i.test(key)
      ? [{ at: `${at}.${key}`, color: child }]
      : colorsIn(child, `${at}.${key}`),
  )
}

/** 验证五套预设的标识集合、挂载引用与文案完整性。 */
describe('信息卡片的五套预设', () => {
  /** 验证预设标识集合与顺序契约。 */
  it('id 集合恰是写死的这五个，顺序即面板上的排布', () => {
    expect(INFO_CARD_PRESETS.map((preset) => preset.id)).toEqual([
      'kpi-single',
      'kpi-grid',
      'icon-grid',
      'icon-column',
      'plain-grid',
    ])
  })

  /** 验证清单直接引用同一份预设数组。 */
  it('清单挂的就是这一份，不是另抄的一份', () => {
    expect(manifest.configPresets).toBe(INFO_CARD_PRESETS)
  })

  /** 验证每套预设均具备非空标签与说明。 */
  it('每套都有按钮文案与一句话说明', () => {
    const thin = INFO_CARD_PRESETS.filter(
      (preset) => preset.label.trim() === '' || (preset.hint ?? '') === '',
    ).map((preset) => preset.id)

    expect(thin).toEqual([])
  })
})

/** 验证预设写入的配置键集合合法且完整。 */
describe('预设写的键', () => {
  /** 验证预设配置中的全部键均属于清单顶层键。 */
  it('每个键都在清单的顶层键集合里', () => {
    const unknown = INFO_CARD_PRESETS.flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !TOP_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(unknown).toEqual([])
  })

  /** 验证五套预设覆盖完全相同的 31 个键。 */
  it('五套写的是同一组键——少一个键就会让上一套的那个取值原样残留', () => {
    const shapes = INFO_CARD_PRESETS.map((preset) =>
      Object.keys(preset.config).sort().join(','),
    )

    expect(new Set(shapes).size).toBe(1)
    expect(Object.keys(INFO_CARD_PRESETS[0]?.config ?? {})).toHaveLength(31)
  })

  /** 验证预设覆盖除内容键外的全部顶层字段。 */
  it('顶层观感字段全部由预设覆盖', () => {
    const wrote = new Set(Object.keys(INFO_CARD_PRESETS[0]?.config ?? {}))
    const missing = [...TOP_KEYS].filter(
      (key) => !wrote.has(key) && !CONTENT_KEYS.includes(key),
    )

    expect(missing).toEqual([])
  })

  /** 验证预设不包含任何内容键且内容键均在清单内。 */
  it('内容键一个都不写：预设换的是观感，不是把用户配好的格抹掉', () => {
    const wiped = INFO_CARD_PRESETS.flatMap((preset) =>
      CONTENT_KEYS.filter((key) => key in preset.config).map(
        (key) => `${preset.id}.${key}`,
      ),
    )

    expect(wiped).toEqual([])
    expect(CONTENT_KEYS.filter((key) => TOP_KEYS.has(key))).toEqual(
      CONTENT_KEYS,
    )
  })
})

/** 验证预设配置取值的枚举合法性、簇键序与主题色规范。 */
describe('预设写的取值', () => {
  /** 验证全部预设中的枚举值均落在字段选项内。 */
  it('每个枚举取值都在该字段的选项里，簇内也一样', () => {
    const stray = INFO_CARD_PRESETS.flatMap((preset) =>
      strayEnums(SCHEMA, preset.config, preset.id),
    )

    expect(stray).toEqual([])
  })

  /** 验证枚举扫描器能够检出顶层及嵌套非法档位。 */
  it('扫描器认得出真写错了档位的那一处', () => {
    expect(strayEnums(SCHEMA, { cellShell: '描边卡' }, 'demo')).toEqual([
      'demo.cellShell=描边卡',
    ])
    expect(strayEnums(SCHEMA, { icon: { mode: 'badges' } }, 'demo')).toEqual([
      'demo.icon.mode=badges',
    ])
  })

  /** 验证各预设的列数取值均为字符串档位。 */
  it('列数写的是字符串档值——写成数字判不中白名单，静默回落自动', () => {
    const columns = INFO_CARD_PRESETS.map((preset) => preset.config.columns)

    expect(columns).toEqual(['auto', 'auto', '2', '2', 'auto'])
    expect(columns.every((value) => typeof value === 'string')).toBe(true)
  })

  /** 验证每套预设观感对象簇的子键与字段默认键序完全一致。 */
  it('每套都写全观感配置簇，子键顺序与缺省值相同', () => {
    const drift = INFO_CARD_PRESETS.flatMap((preset) =>
      APPEARANCE_OBJECT_FIELDS.map((field) => ({
        at: `${preset.id}.${field.key}`,
        wrote: Object.keys(asRecord(preset.config[field.key])).join(),
        want: Object.keys(asRecord(field.default)).join(),
      })),
    ).filter((row) => row.wrote !== row.want)

    expect(APPEARANCE_OBJECT_FIELDS.length).toBeGreaterThan(0)
    expect(drift).toEqual([])
  })

  /** 验证非空颜色配置一律使用 CSS 变量引用。 */
  it('颜色一律 var(--…) 引用：算出来的色值换肤时不跟着走', () => {
    const literal = INFO_CARD_PRESETS.flatMap((preset) =>
      colorsIn(preset.config, preset.id),
    ).filter((entry) => entry.color !== '' && !entry.color.startsWith('var(--'))

    expect(literal).toEqual([])
  })

  /** 验证颜色扫描器覆盖顶层及对象簇嵌套颜色字段。 */
  it('扫描器真的走到了簇里那一层颜色，不是只扫了顶层', () => {
    const found = INFO_CARD_PRESETS.flatMap((preset) =>
      colorsIn(preset.config, preset.id),
    ).map((entry) => entry.at)

    expect(found).toContain('kpi-single.valueColor')
    expect(found).toContain('icon-grid.icon.borderColor')
  })

  /** 验证五套预设均不包含 rules 键且默认关闭状态点。 */
  it('五套都不碰取值规则，也都不画状态点：没有判据就连正常都不该说', () => {
    expect(
      INFO_CARD_PRESETS.filter((preset) => 'rules' in preset.config),
    ).toEqual([])
    expect(
      INFO_CARD_PRESETS.every((preset) => preset.config.statusDot === 'none'),
    ).toBe(true)
  })

  /** 验证五套预设默认均关闭千分位格式。 */
  it('千分位五套都关着——三个参考模块的缺省都是关的', () => {
    expect(
      INFO_CARD_PRESETS.every((preset) => preset.config.thousands === false),
    ).toBe(true)
  })
})

/** 验证单值大字预设的关键配置取值。 */
describe('单值大字这一套', () => {
  /** 验证容器留白与格内零留白设置。 */
  it('整块留白就是参考仓那一处 padding，格自己不再留白，否则左右翻倍', () => {
    const config = configOf('kpi-single')

    expect([config.layout, config.padX, config.padY]).toEqual(['single', 12, 4])
    expect([config.cellShell, config.cellPadX, config.cellPadY]).toEqual([
      'plain',
      0,
      0,
    ])
  })

  /** 验证居中对齐、标签位置、字号辉光与单位配置。 */
  it('居中大字、标签在下、单位十三号，辉光十二', () => {
    const config = configOf('kpi-single')

    expect([config.align, config.labelPlace, config.labelSize]).toEqual([
      'center',
      'below',
      12,
    ])
    expect([config.valueSize, config.valueGlow]).toEqual([0, 12])
    expect(config.unit).toEqual({
      place: 'baseline',
      size: 13,
      tone: 'secondary',
      opacity: 1,
    })
  })

  /** 验证角标配置与唯一开启涨跌对比的契约。 */
  it('右上角标二十像素、压到八五成不透明，涨跌块只有这一套开着', () => {
    expect(configOf('kpi-single').icon).toMatchObject({
      mode: 'corner',
      size: 20,
      opacity: 0.85,
    })
    expect(
      INFO_CARD_PRESETS.filter(
        (preset) => asRecord(preset.config.compare).show === true,
      ).map((preset) => preset.id),
    ).toEqual(['kpi-single'])
    expect(configOf('kpi-single').compare).toEqual({
      show: true,
      mode: 'percent',
      label: '',
      invertTrend: false,
    })
  })
})

/** 验证指标小卡预设的关键配置取值。 */
describe('指标小卡这一套', () => {
  /** 验证网格排布、左色条外壳与间距留白设置。 */
  it('描边渐变小卡加左侧发光竖条，格内留白与格间距逐字对上参考观感', () => {
    const config = configOf('kpi-grid')

    expect([config.layout, config.columns, config.cellShell]).toEqual([
      'grid',
      'auto',
      'accent',
    ])
    expect([config.gapX, config.gapY, config.padX, config.padY]).toEqual([
      10, 10, 10, 6,
    ])
    expect([config.cellPadX, config.cellPadY]).toEqual([12, 8])
  })

  /** 验证仅指标小卡预设启用上浮悬停效果。 */
  it('悬停会上浮：参考仓那一处 hover 带位移，所以不是提亮档', () => {
    const hovers = INFO_CARD_PRESETS.map((preset) => [
      preset.id,
      preset.config.hover,
    ])

    expect(hovers).toEqual([
      ['kpi-single', 'none'],
      ['kpi-grid', 'lift'],
      ['icon-grid', 'none'],
      ['icon-column', 'none'],
      ['plain-grid', 'none'],
    ])
  })

  /** 验证自适应字号、辉光半径与标签顶部位置。 */
  it('自适应字号配十号辉光，标签在上', () => {
    const config = configOf('kpi-grid')

    expect([config.valueSize, config.valueGlow, config.labelPlace]).toEqual([
      0,
      10,
      'above',
    ])
  })
})

/** 验证图标网格与图标竖排两套预设的关键配置取值。 */
describe('图标网格与图标竖排两套', () => {
  /** 验证无外层与格间留白而仅保留格内留白。 */
  it('格子彼此相接：整块与格间距全是零，留白只在格内', () => {
    const config = configOf('icon-grid')

    expect([config.gapX, config.gapY, config.padX, config.padY]).toEqual([
      0, 0, 0, 0,
    ])
    expect([config.cellShell, config.cellPadX, config.cellPadY]).toEqual([
      'plain',
      10,
      5,
    ])
  })

  /** 验证标签色调透明度与固定读数字号无辉光配置。 */
  it('标签走标题色压到六成，读数钉死二十六号且不带辉光', () => {
    const config = configOf('icon-grid')

    expect([config.labelSize, config.labelTone, config.labelOpacity]).toEqual([
      13,
      'title',
      0.6,
    ])
    expect([config.valueSize, config.valueGlow, config.valueFont]).toEqual([
      26,
      0,
      'digit',
    ])
  })

  /** 验证图标容器完整子键及默认留空配色项。 */
  it('圆形图标容器十二个子键写全，参考仓那三个不存在的 token 一律留空', () => {
    expect(configOf('icon-grid').icon).toEqual({
      mode: 'badge',
      position: 'left',
      size: 40,
      shape: 'circle',
      bgFrom: '',
      bgTo: '',
      bgAngle: 135,
      borderColor: '',
      glow: 8,
      gap: 10,
      fontSize: 18,
      opacity: 1,
    })
  })

  /** 验证单位采用主色并设置半透明度。 */
  it('单位取最接近参考仓那档标题色的正文档，并压到五成', () => {
    expect(configOf('icon-grid').unit).toEqual({
      place: 'baseline',
      size: 12,
      tone: 'primary',
      opacity: 0.5,
    })
  })

  /** 验证竖排与网格预设仅在图标方位与对齐方式存在差异。 */
  it('竖排与网格只差图标方位与对齐两处——只换方位会得到图标在上而文字仍左对齐', () => {
    const grid = configOf('icon-grid')
    const column = configOf('icon-column')
    const differing = Object.keys(grid).filter(
      (key) => JSON.stringify(grid[key]) !== JSON.stringify(column[key]),
    )

    expect(differing.sort()).toEqual(['align', 'icon'])
    expect([column.align, asRecord(column.icon).position]).toEqual([
      'center',
      'top',
    ])
  })
})

/** 验证裸排网格预设的关键配置取值。 */
describe('裸排网格这一套', () => {
  /** 验证无外壳、无悬停、无图标及紧凑间距设置。 */
  it('无边框无底也不画图标，密排靠格间距与格内留白', () => {
    const config = configOf('plain-grid')

    expect([config.cellShell, config.hover]).toEqual(['plain', 'none'])
    expect(asRecord(config.icon).mode).toBe('none')
    expect([
      config.gapX,
      config.gapY,
      config.cellPadX,
      config.cellPadY,
    ]).toEqual([8, 8, 8, 6])
  })

  /** 验证无图标预设仍保留完整图标配置簇。 */
  it('不画图标的两套把图标簇留在缺省档，不是把这个簇整块漏掉', () => {
    const plain = asRecord(configOf('plain-grid').icon)

    expect(plain).toEqual(asRecord(configOf('kpi-grid').icon))
    expect(Object.keys(plain)).toEqual(
      Object.keys(asRecord(SCHEMA.find((f) => f.key === 'icon')?.default)),
    )
  })
})
