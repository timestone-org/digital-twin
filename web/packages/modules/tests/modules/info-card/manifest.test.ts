/**
 * @fileoverview 验证信息卡片清单的身份属性、字段预算、默认值与条件显示规则、绑定槽及画布预览契约。
 */
import type { BindingSpec, ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  CARD_ITEMS_KEY,
  CARD_SLOT_KEY,
} from '../../../src/modules/info-card/cells'
import manifest from '../../../src/modules/info-card/manifest'
import {
  CARD_COLUMNS,
  CARD_ICON_MODES,
  CARD_LABEL_PLACES,
  CARD_LAYOUTS,
  CARD_UNIT_PLACES,
  CARD_VALUE_KINDS,
} from '../../../src/modules/info-card/options'

const SCHEMA = manifest.configSchema // 信息卡片顶层配置字段清单
const TOP_KEYS = new Set(SCHEMA.map((field) => field.key)) // 顶层字段键集合

/**
 * 按键名查找顶层配置字段。
 * @param key 顶层字段键名
 */
function field(key: string): ConfigField | undefined {
  return SCHEMA.find((item) => item.key === key)
}

/** 返回数据格行内配置字段列表。 */
function itemFields(): readonly ConfigField[] {
  return field(CARD_ITEMS_KEY)?.itemSchema ?? []
}

/**
 * 在指定容器字段下按键名查找子字段。
 * @param parent 父字段键名
 * @param key 子字段键名
 */
function subField(parent: string, key: string): ConfigField | undefined {
  const owner = field(parent)
  return [...(owner?.fields ?? []), ...(owner?.itemSchema ?? [])].find(
    (item) => item.key === key,
  )
}

/** 返回所有对象簇类型的顶层配置字段。 */
function objectFields(): readonly ConfigField[] {
  return SCHEMA.filter((item) => item.type === 'object')
}

/**
 * 提取对象值的自有键名列表。
 * @param value 待检查值
 */
function defaultKeys(value: unknown): string[] {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.keys(value)
    : []
}

/**
 * 提取枚举字段的选项取值列表。
 * @param target 枚举配置字段
 */
function optionValues(target: ConfigField | undefined): unknown[] {
  return (target?.options ?? []).map((option) => option.value)
}

/**
 * 递归收集所有容器字段所在的嵌套深度。
 * @param fields 当前层级字段列表
 * @param depth 当前层级深度
 */
function containerDepths(fields: readonly ConfigField[], depth = 0): number[] {
  return fields.flatMap((item) => {
    const children = item.fields ?? item.itemSchema
    if (children === undefined) return []
    return [depth, ...containerDepths(children, depth + 1)]
  })
}

/** 展平返回顶层、对象簇与行内全部配置字段。 */
function everyField(): ConfigField[] {
  return [
    ...SCHEMA,
    ...SCHEMA.flatMap((item) => [
      ...(item.fields ?? []),
      ...(item.itemSchema ?? []),
    ]),
  ]
}

/** 返回清单声明的首个绑定槽。 */
function slot(): BindingSpec | undefined {
  return manifest.bindings[0]
}

/** 验证信息卡片清单的身份、尺寸与交互能力声明。 */
describe('信息卡片清单的身份', () => {
  /** 验证模块标识、分类、图标与外框声明。 */
  it('是数据类的多点位展示模块，吃平台那套统一卡片外观', () => {
    expect(manifest.type).toBe('info-card')
    expect(manifest.displayName).toBe('信息卡片')
    expect(manifest.category).toBe('数据')
    expect(manifest.icon).toBe('layout-grid')
    expect(manifest.chrome).toBeUndefined()
    expect(manifest.chromeConfigurable).toBeUndefined()
    expect(manifest.unsupportedChromeKeys).toBeUndefined()
  })

  /** 验证默认尺寸与最小尺寸限制。 */
  it('默认尺寸摆得下两行小卡，最小尺寸仍留得住一个读数', () => {
    expect(manifest.defaultSize).toEqual({
      width: 420,
      height: 220,
      minWidth: 120,
      minHeight: 64,
    })
  })

  /** 验证模块自管状态展示与点击交互声明。 */
  it('逐格自己交代取数状态，并按格上抛联动值', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBe(true)
    expect(manifest.interactionEvents).toBeUndefined()
  })
})

/** 验证信息卡片配置字段数量与嵌套预算。 */
describe('信息卡片的字段预算', () => {
  /** 验证顶层字段总数及键名唯一性。 */
  it('顶层三十六个字段，键唯一', () => {
    expect(SCHEMA).toHaveLength(36)
    expect(TOP_KEYS.size).toBe(36)
  })

  /** 验证顶层各分组字段数量分布。 */
  it('各分段字段数符合设计预算', () => {
    const counts = new Map<string, number>()
    for (const item of SCHEMA) {
      const group = item.group ?? ''
      counts.set(group, (counts.get(group) ?? 0) + 1)
    }

    expect([...counts]).toEqual([
      ['内容', 3],
      ['排布', 6],
      ['外壳', 4],
      ['标签', 5],
      ['数值', 11],
      ['单位', 1],
      ['格式', 2],
      ['图标', 1],
      ['对比', 1],
      ['告警', 2],
    ])
  })

  /** 验证行内字段列表顺序与唯一性。 */
  it('行内十二个字段，键唯一', () => {
    const keys = itemFields().map((item) => item.key)

    expect(keys).toEqual([
      'label',
      'unit',
      'precision',
      'valueKind',
      'trueText',
      'falseText',
      'trueColor',
      'falseColor',
      'emoji',
      'icon',
      'color',
      'emitValue',
    ])
    expect(new Set(keys).size).toBe(keys.length)
  })

  /** 验证不存在深度达到三层的容器字段。 */
  it('没有第三层容器字段——真降级时面板只是悄悄换成一个 JSON 文本框', () => {
    const depths = containerDepths(SCHEMA)

    expect(depths.length).toBeGreaterThan(0)
    expect(depths.filter((depth) => depth >= 3)).toEqual([])
  })

  /** 验证图标字段配置结构合法。 */
  it('图标字段只写 type，不写契约里没有的 assetKind', () => {
    expect(subField(CARD_ITEMS_KEY, 'icon')).toEqual({
      key: 'icon',
      label: '素材图标',
      group: '标记与联动',
      type: 'image',
      default: '',
      help: expect.any(String) as string,
    })
  })
})

/** 验证字段默认值完整性与枚举选项一致性。 */
describe('信息卡片的缺省', () => {
  /** 验证全部顶层字段均声明了默认值。 */
  it('每个顶层字段都有缺省，摊得出一份完整配置', () => {
    const missing = SCHEMA.filter((item) => item.default === undefined).map(
      (item) => item.key,
    )

    expect(missing).toEqual([])
  })

  /** 验证全部行内字段均声明了默认值及真假色字段配置。 */
  it('行内十二个字段也都有缺省，没有「留空 = 不判」的量程键', () => {
    const missing = itemFields()
      .filter((item) => item.default === undefined)
      .map((item) => item.key)

    expect(missing).toEqual([])
    expect(subField(CARD_ITEMS_KEY, 'trueColor')).toMatchObject({
      type: 'color',
      default: '',
      span: 'half',
    })
    expect(subField(CARD_ITEMS_KEY, 'falseColor')).toMatchObject({
      type: 'color',
      default: '',
      span: 'half',
    })
  })

  /** 验证每个对象簇的默认键集合与子字段顺序一致。 */
  it('每个簇都有整块缺省，键集合与子字段逐字相同（含顺序）', () => {
    const drift = objectFields()
      .map((item) => ({
        key: item.key,
        onField: defaultKeys(item.default),
        onFields: (item.fields ?? []).map((child) => child.key),
      }))
      .filter((row) => row.onField.join() !== row.onFields.join())

    expect(objectFields().map((item) => item.key)).toEqual([
      'booleanColors',
      'unit',
      'icon',
      'compare',
    ])
    expect(drift).toEqual([])
  })

  /** 验证卡片级开关量颜色默认留空。 */
  it('开关量颜色各自留空时沿用原有颜色', () => {
    expect(field('booleanColors')?.default).toEqual({
      trueColor: '',
      falseColor: '',
    })
  })

  /** 验证图标对象簇的子键集合与顺序。 */
  it('图标那一簇十二个子键，角标与图标容器共用同一套旋钮', () => {
    expect(defaultKeys(field('icon')?.default)).toEqual([
      'mode',
      'position',
      'size',
      'shape',
      'bgFrom',
      'bgTo',
      'bgAngle',
      'borderColor',
      'glow',
      'gap',
      'fontSize',
      'opacity',
    ])
  })

  /** 验证单位与对比对象簇的子键集合与顺序。 */
  it('单位四个子键、涨跌块四个子键', () => {
    expect(defaultKeys(field('unit')?.default)).toEqual([
      'place',
      'size',
      'tone',
      'opacity',
    ])
    expect(defaultKeys(field('compare')?.default)).toEqual([
      'show',
      'mode',
      'label',
      'invertTrend',
    ])
  })

  /** 验证图标底色与描边色默认留空。 */
  it('图标底色与描边缺省留空——那三个参考仓 token 本仓没有，填进去等于把底画没', () => {
    expect(field('icon')?.default).toMatchObject({
      bgFrom: '',
      bgTo: '',
      borderColor: '',
    })
  })

  /** 验证读数字号及比例轨道相关字段默认值与约束。 */
  it('读数字号缺省是自适应那一档的哨兵零，不是某个具体字号', () => {
    expect(field('valueSize')?.default).toBe(0)
    expect(field('showPercentRail')).toMatchObject({
      type: 'boolean',
      default: false,
    })
    expect(field('percentRailMin')).toMatchObject({
      type: 'range',
      default: 0,
      min: 0,
      max: 95,
      step: 1,
      when: { key: 'showPercentRail', in: [true] },
    })
    expect(field('valueSize')?.min).toBe(0)
    expect(field('valueSize')?.max).toBe(200)
  })

  /** 验证全部枚举字段默认值均在选项列表内。 */
  it('每个枚举字段的缺省都落在自己的选项里，簇内与行内也一样', () => {
    const stray = everyField()
      .filter((item) => item.type === 'enum')
      .filter(
        (item) =>
          !(item.options ?? []).some((option) => option.value === item.default),
      )
      .map((item) => item.key)

    expect(stray).toEqual([])
  })

  /** 验证全部枚举字段均有非空且无重复的选项。 */
  it('每个枚举字段都真给了选项，且取值不重复', () => {
    const broken = everyField()
      .filter((item) => item.type === 'enum')
      .map((item) => (item.options ?? []).map((option) => option.value))
      .filter(
        (values) =>
          values.length === 0 || new Set(values).size !== values.length,
      )

    expect(broken).toEqual([])
  })
})

/** 验证清单枚举选项直接来源于取值表常量。 */
describe('信息卡片的枚举档位来自那张取值表', () => {
  /** 验证各枚举字段选项与对应取值表一致。 */
  it('清单摊的就是取值表本身，不是另手抄的一份', () => {
    expect(optionValues(field('layout'))).toEqual(
      CARD_LAYOUTS.map((option) => option.value),
    )
    expect(optionValues(field('labelPlace'))).toEqual(
      CARD_LABEL_PLACES.map((option) => option.value),
    )
    expect(optionValues(subField('unit', 'place'))).toEqual(
      CARD_UNIT_PLACES.map((option) => option.value),
    )
    expect(optionValues(subField('icon', 'mode'))).toEqual(
      CARD_ICON_MODES.map((option) => option.value),
    )
    expect(optionValues(subField(CARD_ITEMS_KEY, 'valueKind'))).toEqual(
      CARD_VALUE_KINDS.map((option) => option.value),
    )
  })

  /** 验证列数选项与取值表一致且均为字符串。 */
  it('列数的档值一律是字符串——写成数字判不中白名单，墙上静默少了列数', () => {
    const values = optionValues(field('columns'))

    expect(values).toEqual(CARD_COLUMNS.map((option) => option.value))
    expect(values.every((value) => typeof value === 'string')).toBe(true)
  })
})

/** 验证配置字段的条件显示依赖有效。 */
describe('信息卡片的条件显示', () => {
  /** 验证渐变色标与角度字段仅在渐变模式下显示。 */
  it('渐变的两个旋钮只在渐变档露出来', () => {
    expect(field('valueGradient')).toMatchObject({
      when: { key: 'valueFill', in: ['gradient'] },
    })
    expect(field('gradientAngle')).toMatchObject({
      when: { key: 'valueFill', in: ['gradient'] },
    })
  })

  /** 验证图标容器与对比细项的条件显示依赖。 */
  it('图标容器与涨跌细项只在对应开关启用时显示', () => {
    for (const key of [
      'position',
      'shape',
      'bgFrom',
      'bgTo',
      'bgAngle',
      'borderColor',
      'glow',
      'gap',
    ]) {
      expect(subField('icon', key)?.when).toEqual({
        key: 'mode',
        in: ['badge'],
      })
    }
    for (const key of ['mode', 'label', 'invertTrend']) {
      expect(subField('compare', key)?.when).toEqual({
        key: 'show',
        in: [true],
      })
    }
  })

  /** 验证所有顶层条件显示引用存在的同级字段。 */
  it('每条条件显示都指着一个真存在的同级字段', () => {
    const dangling = SCHEMA.filter((item) => item.when !== undefined)
      .filter((item) => !TOP_KEYS.has(item.when?.key ?? ''))
      .map((item) => item.key)

    expect(dangling).toEqual([])
  })

  /** 验证行内开关量字段仅在布尔值类型下显示。 */
  it('行内的开关量文案与颜色只在开关量档露出来，指的也是行内的同级字段', () => {
    const keys = new Set(itemFields().map((item) => item.key))
    const conditional = itemFields().filter((item) => item.when !== undefined)

    expect(conditional.map((item) => item.key)).toEqual([
      'trueText',
      'falseText',
      'trueColor',
      'falseColor',
    ])
    expect(
      conditional.filter((item) => !keys.has(item.when?.key ?? '')),
    ).toEqual([])
    for (const item of conditional) {
      expect(item.when).toEqual({ key: 'valueKind', in: ['boolean'] })
    }
  })
})

/** 验证绑定槽及子槽结构契约。 */
describe('信息卡片的绑定槽', () => {
  /** 验证唯一数组绑定槽启用钉实体模式。 */
  it('只有一个数组槽，格钉在配置里的项上', () => {
    expect(manifest.bindings).toHaveLength(1)
    expect(slot()?.key).toBe(CARD_SLOT_KEY)
    expect(slot()?.dataType).toBe('number')
    expect(slot()?.isArray).toBe(true)
    expect(slot()?.isEntityPinned).toBe(true)
  })

  /** 验证数组绑定槽包含 value 与 aux 两个子槽。 */
  it('两个子槽逐字对上：一个主读数 + 一个对比值', () => {
    expect((slot()?.arrayFields ?? []).map((item) => item.key)).toEqual([
      'value',
      'aux',
    ])
  })

  /** 验证绑定槽与子槽均不设置必填、时序或枚举映射属性。 */
  it('一个子槽都不必绑，也一个都不是时序槽、不带枚举映射', () => {
    const specs = [...manifest.bindings, ...(slot()?.arrayFields ?? [])]

    expect(specs.filter((item) => item.isRequired !== undefined)).toEqual([])
    expect(specs.filter((item) => item.isTimeSeries !== undefined)).toEqual([])
    expect(specs.filter((item) => item.enumMap !== undefined)).toEqual([])
  })
})

/** 验证绑定行数与行名派生回调。 */
describe('信息卡片派生的绑点行', () => {
  /** 验证绑定行数随配置格数变化并在空配置时返回 0。 */
  it('行数跟着配置里的格走，一格都没有时给的是 0 而不是漏掉这个键', () => {
    expect(manifest.bindingRowCounts?.({})).toEqual({ [CARD_SLOT_KEY]: 0 })
    expect(
      manifest.bindingRowCounts?.({
        [CARD_ITEMS_KEY]: [{ label: '甲' }, { label: '乙' }],
      }),
    ).toEqual({ [CARD_SLOT_KEY]: 2 })
  })

  /** 验证异常行元素仍计入绑定行数。 */
  it('脏行不丢：丢一格会让它之后每一条绑定改喂前一格，而界面上一切正常', () => {
    expect(
      manifest.bindingRowCounts?.({ [CARD_ITEMS_KEY]: [{}, '不是一行', 7] }),
    ).toEqual({ [CARD_SLOT_KEY]: 3 })
  })

  /** 验证行名挂载于首个子槽键并包含联动标识。 */
  it('行名挂在这一格第一个子槽的 fieldKey 上，并带一份可核对的标识', () => {
    const labels = manifest.bindingRowLabels?.({
      [CARD_ITEMS_KEY]: [{ label: '瞬时流量', emitValue: 'flow-1' }],
    })

    expect(Object.keys(labels ?? {})).toEqual([`${CARD_SLOT_KEY}[0].value`])
    expect(labels?.[`${CARD_SLOT_KEY}[0].value`]).toEqual({
      title: expect.stringContaining('瞬时流量') as string,
      id: 'flow-1',
    })
  })

  /** 验证未命名格在绑点行名中回退显示序号名称。 */
  it('没配名称的格在绑点面板上仍按格号称呼，不是一串没有名字的行', () => {
    const labels = manifest.bindingRowLabels?.({
      [CARD_ITEMS_KEY]: [{ label: '' }, { label: '' }],
    })

    expect(labels?.[`${CARD_SLOT_KEY}[1].value`]).toEqual({
      title: '第 2 格',
      id: '',
    })
  })
})

/** 验证画布预览配置与示例数据一致性。 */
describe('信息卡片的画布预览', () => {
  /** 验证预览仅包含合法键且格数与读数长度一致。 */
  it('预览只提清单里有的键，且演示格数与演示读数对得上', () => {
    const config = manifest.preview?.config ?? {}
    const values = manifest.preview?.values ?? {}
    const cells = config[CARD_ITEMS_KEY]
    const readings = values[CARD_SLOT_KEY]

    expect(Object.keys(config)).toEqual([CARD_ITEMS_KEY])
    expect(Object.keys(values)).toEqual([CARD_SLOT_KEY])
    expect(Array.isArray(cells) && Array.isArray(readings)).toBe(true)
    expect((cells as unknown[]).length).toBe((readings as unknown[]).length)
  })
})
