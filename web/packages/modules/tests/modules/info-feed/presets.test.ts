/**
 * @fileoverview 验证 info-feed 配置预设的数据结构、键集合、枚举取值、色板字段与颜色 token 约束。
 */
import { styleKeysOf, type ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/info-feed/manifest'
import { INFO_FEED_PRESETS } from '../../../src/modules/info-feed/presets'

const SCHEMA = manifest.configSchema // 模块配置字段定义列表
const TOP_KEYS = new Set(SCHEMA.map((field) => field.key)) // 清单顶层字段键集合

const CONTENT_KEYS = manifest.contentKeys ?? [] // 清单声明的内容键列表
const STYLE_KEYS = styleKeysOf(manifest) // 清单声明的样式键列表
// 预设允许覆盖的语义键集合
const SEMANTIC_PRESET_KEYS = ['levels', 'sortByRank'] as const

// 气象预警橙色混合主题色表达式
const WEATHER_ORANGE =
  'color-mix(in srgb, var(--state-warning) 55%, var(--state-danger))'

/**
 * 将未知值安全收窄为键值记录对象。
 * @param value 待转换的输入值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值安全收窄为数组。
 * @param value 待转换的输入值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 提取配置字段允许的枚举取值列表。
 * @param field 配置字段定义
 */
function optionValues(field: ConfigField): unknown[] {
  return (field.options ?? []).map((option) => option.value)
}

/**
 * 收集记录中超出字段可选范围的枚举取值路径。
 * @param fields 当前层级字段定义列表
 * @param record 待校验的配置记录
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
 * @param field 父级配置字段定义
 * @param value 字段当前值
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
 * 递归收集配置对象中的所有颜色字段取值及路径。
 * @param value 待扫描的配置值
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

/** 收集所有预设中的颜色取值及路径。 */
function allColors(): { at: string; color: string }[] {
  return INFO_FEED_PRESETS.flatMap((preset) =>
    colorsIn(preset.config, preset.id),
  )
}

/**
 * 读取指定预设的级别色板条目列表。
 * @param id 预设标识
 */
function levelsOf(id: string): Record<string, unknown>[] {
  const preset = INFO_FEED_PRESETS.find((item) => item.id === id)
  return asArray(preset?.config.levels).map(asRecord)
}

/** 验证预设列表的标识、挂载引用与文案完整性。 */
describe('信息流的两套预设', () => {
  /** 验证预设标识集合与排列顺序。 */
  it('id 集合恰是写死的这两个，顺序即面板上的排布', () => {
    expect(INFO_FEED_PRESETS.map((preset) => preset.id)).toEqual([
      'feed-plain',
      'weather-alert',
    ])
  })

  /** 验证清单直接引用同一份预设数组。 */
  it('清单挂的就是这一份，不是另抄的一份', () => {
    expect(manifest.configPresets).toBe(INFO_FEED_PRESETS)
  })

  /** 验证每套预设均包含非空按钮文案与说明。 */
  it('每套都有按钮文案与一句话说明', () => {
    const thin = INFO_FEED_PRESETS.filter(
      (preset) => preset.label.trim() === '' || (preset.hint ?? '') === '',
    ).map((preset) => preset.id)

    expect(thin).toEqual([])
  })
})

/** 验证预设包含的键集合、键序及语义边界。 */
describe('预设写的键', () => {
  /** 验证预设键均存在于清单顶层字段中。 */
  it('每个键都在清单的顶层键集合里', () => {
    const unknown = INFO_FEED_PRESETS.flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !TOP_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(unknown).toEqual([])
  })

  /** 验证两套预设写入完全相同的键集合。 */
  it('两套写的是同一组键——少一个键就会让上一套的那个取值原样残留', () => {
    const shapes = INFO_FEED_PRESETS.map((preset) =>
      Object.keys(preset.config).sort().join(','),
    )

    expect(new Set(shapes).size).toBe(1)
    expect(Object.keys(INFO_FEED_PRESETS[0]?.config ?? {})).toHaveLength(18)
  })

  /** 验证预设完整覆盖所有样式键。 */
  it('观感键一个不落', () => {
    const wrote = new Set(Object.keys(INFO_FEED_PRESETS[0]?.config ?? {}))
    const missing = STYLE_KEYS.filter((key) => !wrote.has(key))

    expect(missing).toEqual([])
  })

  /** 验证预设键顺序与清单定义一致。 */
  it('键序跟着清单走——两边不同序时，改哪个字段就得在预设里满篇找', () => {
    const semantic = new Set<string>(SEMANTIC_PRESET_KEYS)
    const wanted = SCHEMA.map((field) => field.key).filter(
      (key) => STYLE_KEYS.includes(key) || semantic.has(key),
    )

    expect(
      INFO_FEED_PRESETS.map((preset) => Object.keys(preset.config)),
    ).toEqual(INFO_FEED_PRESETS.map(() => wanted))
  })

  /** 验证预设仅覆盖声明允许的级别语义键。 */
  it('只允许明确声明的级别语义进入预设', () => {
    const semantic = new Set<string>(SEMANTIC_PRESET_KEYS)
    const wiped = INFO_FEED_PRESETS.flatMap((preset) =>
      CONTENT_KEYS.filter(
        (key) => key in preset.config && !semantic.has(key),
      ).map((key) => `${preset.id}.${key}`),
    )

    expect(wiped).toEqual([])
    expect(
      INFO_FEED_PRESETS.flatMap((preset) =>
        SEMANTIC_PRESET_KEYS.filter((key) => !(key in preset.config)).map(
          (key) => `${preset.id}.${key}`,
        ),
      ),
    ).toEqual([])
    expect(CONTENT_KEYS.filter((key) => TOP_KEYS.has(key))).toEqual(
      CONTENT_KEYS,
    )
  })
})

/** 验证预设中枚举值、色板结构及颜色引用规则。 */
describe('预设写的取值', () => {
  /** 验证所有枚举取值均在字段允许选项内。 */
  it('每个枚举取值都在该字段的选项里', () => {
    const stray = INFO_FEED_PRESETS.flatMap((preset) =>
      strayEnums(SCHEMA, preset.config, preset.id),
    )

    expect(stray).toEqual([])
  })

  /** 验证枚举校验器能够检出非法顶层枚举值。 */
  it('扫描器认得出真写错了档位的那一处', () => {
    expect(strayEnums(SCHEMA, { rowBorderStyle: '点线' }, 'demo')).toEqual([
      'demo.rowBorderStyle=点线',
    ])
    expect(strayEnums(SCHEMA, { timePlace: '靠右' }, 'demo')).toEqual([
      'demo.timePlace=靠右',
    ])
  })

  /** 验证枚举校验器能够检出数组行内非法枚举值。 */
  it('扫描器也走得进数组行里的枚举', () => {
    const fake: ConfigField[] = [
      {
        key: 'levels',
        label: '级别色板',
        type: 'array',
        itemSchema: [
          {
            key: 'key',
            label: '级别值',
            type: 'enum',
            options: [{ value: 'red', label: '红' }],
          },
        ],
      },
    ]

    expect(strayEnums(fake, { levels: [{ key: 'orange' }] }, 'demo')).toEqual([
      'demo.levels[0].key=orange',
    ])
  })

  /** 验证色板条目包含完整四个子键且顺序一致。 */
  it('色板每一条都写全四个子键，顺序与清单里的子字段逐字相同', () => {
    const wanted = ['key', 'label', 'color', 'rank'].join()
    const drift = INFO_FEED_PRESETS.flatMap((preset) =>
      asArray(preset.config.levels)
        .map((row, index) => ({
          at: `${preset.id}.levels[${index}]`,
          wrote: Object.keys(asRecord(row)).join(),
        }))
        .filter((row) => row.wrote !== wanted),
    )

    expect(drift).toEqual([])
    expect(levelsOf('weather-alert')).toHaveLength(5)
  })

  /** 验证所有颜色均由主题变量构成而非字面量色值。 */
  it('颜色里没有一处死色值：每一处都由主题 token 拼出来', () => {
    const literal = allColors().filter(
      (entry) =>
        entry.color !== '' &&
        (!entry.color.includes('var(--') ||
          /#[0-9a-f]{3}|\brgba?\s*\(|\bhsla?\s*\(/i.test(entry.color)),
    )

    expect(literal).toEqual([])
  })

  /** 验证颜色扫描器覆盖色板嵌套层级。 */
  it('扫描器真的走到了色板那一层颜色', () => {
    expect(allColors().map((entry) => entry.at)).toEqual([
      'weather-alert.levels[0].color',
      'weather-alert.levels[1].color',
      'weather-alert.levels[2].color',
      'weather-alert.levels[3].color',
      'weather-alert.levels[4].color',
    ])
  })
})

/** 验证两套预设各自的差异化默认取值。 */
describe('两套预设各自的身份取值', () => {
  /** 验证色板配置与重排开关在两套预设中的差异。 */
  it('缺省那一套留空色板走内置档，只有气象那一套自带色板并开重排', () => {
    const shapes = INFO_FEED_PRESETS.map((preset) => [
      preset.id,
      asArray(preset.config.levels).length,
      preset.config.sortByRank,
    ])

    expect(shapes).toEqual([
      ['feed-plain', 0, false],
      ['weather-alert', 5, true],
    ])
  })

  /** 验证两套预设共享相同的行观感参数。 */
  it('两套的行观感逐字相同：气象那一套只换色板与排序', () => {
    const look = INFO_FEED_PRESETS.map((preset) => [
      preset.config.dotSize,
      preset.config.dotGlow,
      preset.config.levelSize,
      preset.config.textSize,
      preset.config.timeSize,
      preset.config.timePlace,
      preset.config.rowBorderStyle,
      preset.config.rowPadX,
      preset.config.rowPadY,
      preset.config.scrollSpeed,
    ])

    expect(look[0]).toEqual([8, 6, 12, 13, 12, 'right', 'dotted', 4, 7, 3])
    expect(look[1]).toEqual(look[0])
  })

  /** 验证两套预设的展示开关与自动滚动默认开启。 */
  it('三个开关两套都开着，滚动也都开着', () => {
    const switches = INFO_FEED_PRESETS.map((preset) => [
      preset.config.showDot,
      preset.config.showLevel,
      preset.config.showTime,
      preset.config.autoScroll,
    ])

    expect(switches).toEqual([
      [true, true, true, true],
      [true, true, true, true],
    ])
  })
})

/** 验证气象预警预设的五档级别定义。 */
describe('气象那一套的五档级别', () => {
  /** 验证五档级别键值唯一且权重严格降序排列。 */
  it('五个级别值互不重复，权重严格降序，橙插在红与黄之间', () => {
    const rows = levelsOf('weather-alert')

    expect(rows.map((row) => row.key)).toEqual([
      'red',
      'orange',
      'yellow',
      'blue',
      'green',
    ])
    expect(rows.map((row) => row.rank)).toEqual([5, 4, 3, 2, 1])
  })

  /** 验证五档预警使用规范官方文案。 */
  it('级别文字写的是官方说法，不是把颜色名复述一遍', () => {
    expect(levelsOf('weather-alert').map((row) => row.label)).toEqual([
      '红色预警',
      '橙色预警',
      '黄色预警',
      '蓝色预警',
      '预警解除',
    ])
  })

  /** 验证橙色使用主题预警与危险色混合表达式。 */
  it('橙是唯一一处不是直引 token 的颜色，由黄与红两个 token 调出来', () => {
    const mixed = allColors().filter(
      (entry) => !entry.color.startsWith('var(--'),
    )

    expect(mixed.map((entry) => entry.at)).toEqual([
      'weather-alert.levels[1].color',
    ])
    expect(mixed[0]?.color).toBe(WEATHER_ORANGE)
  })

  /** 验证其余四档直接引用主题状态色变量。 */
  it('另外四档直引主题状态色，换肤时跟着走', () => {
    const direct = levelsOf('weather-alert')
      .filter((row) => row.key !== 'orange')
      .map((row) => row.color)

    expect(direct).toEqual([
      'var(--state-danger)',
      'var(--state-warning)',
      'var(--state-info)',
      'var(--state-success)',
    ])
  })
})
