/**
 * @fileoverview 验证仪表卡片清单的字段预算、缺省值、枚举选项、条件显示、绑定槽与预览契约。
 */
import type { BindingSpec, ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  GAUGE_ARC_SPAN_DEFAULT,
  GAUGE_ARC_SPAN_MAX,
  GAUGE_ARC_SPAN_MIN,
  GAUGE_TICK_COUNT_DEFAULT,
  GAUGE_TICK_COUNT_MAX,
  GAUGE_TICK_COUNT_MIN,
} from '../../../src/modules/gauge-card/geometry'
import {
  GAUGE_ITEMS_KEY,
  GAUGE_SLOT_KEY,
} from '../../../src/modules/gauge-card/gauges'
import { GAUGE_SIZE_BOUNDS } from '../../../src/modules/gauge-card/look'
import manifest from '../../../src/modules/gauge-card/manifest'
import {
  GAUGE_COLUMNS,
  GAUGE_FILL_STYLES,
  GAUGE_LABEL_PLACES,
  GAUGE_LABEL_TONES,
  GAUGE_LAYOUTS,
  GAUGE_READOUT_PLACES,
  GAUGE_READOUTS,
  GAUGE_SHAPES,
  GAUGE_THICKNESS_MAX,
  GAUGE_UNIT_PLACES,
} from '../../../src/modules/gauge-card/options'

const SCHEMA = manifest.configSchema // 清单配置字段列表
const TOP_KEYS = new Set(SCHEMA.map((field) => field.key)) // 顶层配置键集合

/**
 * 按键名查找顶层配置字段。
 * @param key 顶层字段键名
 */
function field(key: string): ConfigField | undefined {
  return SCHEMA.find((item) => item.key === key)
}

/** 读取仪表行项目的子字段定义列表。 */
function itemFields(): readonly ConfigField[] {
  return field(GAUGE_ITEMS_KEY)?.itemSchema ?? []
}

/**
 * 按父字段键与子字段键查找嵌套配置字段。
 * @param parent 父字段键名
 * @param key 子字段键名
 */
function subField(parent: string, key: string): ConfigField | undefined {
  const owner = field(parent)
  return [...(owner?.fields ?? []), ...(owner?.itemSchema ?? [])].find(
    (item) => item.key === key,
  )
}

/** 筛选顶层类型为对象的配置字段。 */
function objectFields(): readonly ConfigField[] {
  return SCHEMA.filter((item) => item.type === 'object')
}

/**
 * 读取普通对象的键名顺序列表。
 * @param value 待检查的值
 */
function defaultKeys(value: unknown): string[] {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.keys(value)
    : []
}

/**
 * 提取配置字段的全部枚举选项值。
 * @param target 目标配置字段
 */
function optionValues(target: ConfigField | undefined): unknown[] {
  return (target?.options ?? []).map((option) => option.value)
}

/**
 * 收集所有包含子容器字段的嵌套层级深度。
 * @param fields 待遍历的配置字段列表
 * @param depth 当前层级深度
 */
function containerDepths(fields: readonly ConfigField[], depth = 0): number[] {
  return fields.flatMap((item) => {
    const children = item.fields ?? item.itemSchema
    if (children === undefined) return []
    return [depth, ...containerDepths(children, depth + 1)]
  })
}

/** 展平返回顶层、簇内及行内的全部配置字段。 */
function everyField(): ConfigField[] {
  return [
    ...SCHEMA,
    ...SCHEMA.flatMap((item) => [
      ...(item.fields ?? []),
      ...(item.itemSchema ?? []),
    ]),
  ]
}

/** 返回清单声明的首个绑定槽定义。 */
function slot(): BindingSpec | undefined {
  return manifest.bindings[0]
}

/** 校验仪表卡片清单的基础身份与能力开关。 */
describe('仪表卡片清单的身份', () => {
  /** 确认模块分类、图标及统一卡片外观声明。 */
  it('是数据类的多点位展示模块，吃平台那套统一卡片外观', () => {
    expect(manifest.type).toBe('gauge-card')
    expect(manifest.displayName).toBe('仪表卡片')
    expect(manifest.category).toBe('数据')
    expect(manifest.icon).toBe('gauge')
    expect(manifest.chrome).toBeUndefined()
    expect(manifest.chromeConfigurable).toBeUndefined()
    expect(manifest.unsupportedChromeKeys).toBeUndefined()
  })

  /** 确认默认与最小尺寸符合契约。 */
  it('默认尺寸摆得下一个弧度盘，最小尺寸仍留得住一条横向条', () => {
    expect(manifest.defaultSize).toEqual({
      width: 320,
      height: 220,
      minWidth: 120,
      minHeight: 96,
    })
  })

  /** 确认自管状态展示与联动事件能力开关。 */
  it('逐个仪表自己交代取数状态，并按仪表上抛联动值', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBe(true)
    expect(manifest.interactionEvents).toBeUndefined()
  })
})

/** 校验顶层与行内配置字段的数量、分组及层级预算。 */
describe('仪表卡片的字段预算', () => {
  /** 确认顶层字段数量为三十二且键名唯一。 */
  it('顶层三十二个字段，键唯一', () => {
    expect(SCHEMA).toHaveLength(32)
    expect(TOP_KEYS.size).toBe(32)
  })

  /** 确认各配置分组及字段数符合预算。 */
  it('三十二个字段分段摆开，每一段的字段数就是设计里的那份预算', () => {
    const counts = new Map<string, number>()
    for (const item of SCHEMA) {
      const group = item.group ?? ''
      counts.set(group, (counts.get(group) ?? 0) + 1)
    }

    expect([...counts]).toEqual([
      ['内容', 3],
      ['排布', 5],
      ['几何', 5],
      ['刻度', 2],
      ['目标', 3],
      ['读数', 5],
      ['单位', 2],
      ['标签', 3],
      ['配色', 2],
      ['格式', 1],
      ['告警', 1],
    ])
  })

  /** 确认行内子字段键名清单及唯一性。 */
  it('行内八个字段，键唯一', () => {
    const keys = itemFields().map((item) => item.key)

    expect(keys).toEqual([
      'label',
      'unit',
      'precision',
      'min',
      'max',
      'target',
      'color',
      'emitValue',
    ])
    expect(new Set(keys).size).toBe(keys.length)
  })

  /** 确认嵌套容器深度不超过三层限制。 */
  it('没有第三层容器字段——真降级时面板只是悄悄换成一个 JSON 文本框', () => {
    const depths = containerDepths(SCHEMA)

    expect(depths.length).toBeGreaterThan(0)
    expect(depths.filter((depth) => depth >= 3)).toEqual([])
  })
})

/** 校验字段缺省值、范围边界与枚举合法性。 */
describe('仪表卡片的缺省', () => {
  /** 确认每个顶层配置字段均有缺省值。 */
  it('每个顶层字段都有缺省，摊得出一份完整配置', () => {
    const missing = SCHEMA.filter((item) => item.default === undefined).map(
      (item) => item.key,
    )

    expect(missing).toEqual([])
  })

  /** 确认行内仅目标值不设置缺省值。 */
  it('行内只有目标值刻意没有缺省：留空 = 不画标记、完成率退回按量程算', () => {
    const missing = itemFields()
      .filter((item) => item.default === undefined)
      .map((item) => item.key)

    expect(missing).toEqual(['target'])
  })

  /** 确认默认量程范围为 0 到 100。 */
  it('量程两端都有缺省，与两个参考模块的零到一百逐字相同', () => {
    expect(subField(GAUGE_ITEMS_KEY, 'min')?.default).toBe(0)
    expect(subField(GAUGE_ITEMS_KEY, 'max')?.default).toBe(100)
  })

  /** 确认对象字段的缺省键顺序与子字段定义一致。 */
  it('两个簇都有整块缺省，键集合与子字段逐字相同（含顺序）', () => {
    const drift = objectFields()
      .map((item) => ({
        key: item.key,
        onField: defaultKeys(item.default),
        onFields: (item.fields ?? []).map((child) => child.key),
      }))
      .filter((row) => row.onField.join() !== row.onFields.join())

    expect(objectFields().map((item) => item.key)).toEqual([
      'geometry',
      'scale',
    ])
    expect(drift).toEqual([])
  })

  /** 确认尺寸簇缺省对象包含预期五个子键及值。 */
  it('尺寸簇五个子键，五档几何各吃其中一段', () => {
    expect(defaultKeys(field('geometry')?.default)).toEqual([
      'thickness',
      'arcSpan',
      'tankWidth',
      'tubeWidth',
      'bulbSize',
    ])
    expect(field('geometry')?.default).toEqual({
      thickness: 0,
      arcSpan: GAUGE_ARC_SPAN_DEFAULT,
      tankWidth: GAUGE_SIZE_BOUNDS.tankWidth.fallback,
      tubeWidth: GAUGE_SIZE_BOUNDS.tubeWidth.fallback,
      bulbSize: GAUGE_SIZE_BOUNDS.bulbSize.fallback,
    })
  })

  /** 确认刻度簇缺省对象包含预期五个子键及值。 */
  it('刻度簇五个子键，「万」格式与它的小数位同住一处', () => {
    expect(defaultKeys(field('scale')?.default)).toEqual([
      'showRange',
      'ticks',
      'tickCount',
      'wanFormat',
      'wanDigits',
    ])
    expect(field('scale')?.default).toEqual({
      showRange: false,
      ticks: false,
      tickCount: GAUGE_TICK_COUNT_DEFAULT,
      wanFormat: false,
      wanDigits: 2,
    })
  })

  /** 确认厚度字段的下界与缺省值为哨兵零。 */
  it('厚度的下界是哨兵零而不是二——拖不到零就再也回不去「随几何档」', () => {
    const thickness = subField('geometry', 'thickness')

    expect(thickness?.default).toBe(0)
    expect(thickness?.min).toBe(0)
    expect(thickness?.max).toBe(GAUGE_THICKNESS_MAX)
  })

  /** 确认张角和刻度数量范围复用几何模块常量。 */
  it('张角与刻度个数的区间就是几何那份常量，不是另手抄的一份', () => {
    expect([
      subField('geometry', 'arcSpan')?.min,
      subField('geometry', 'arcSpan')?.max,
    ]).toEqual([GAUGE_ARC_SPAN_MIN, GAUGE_ARC_SPAN_MAX])
    expect([
      subField('scale', 'tickCount')?.min,
      subField('scale', 'tickCount')?.max,
    ]).toEqual([GAUGE_TICK_COUNT_MIN, GAUGE_TICK_COUNT_MAX])
  })

  /** 确认罐宽、管宽和球径范围及默认值与外观模块一致。 */
  it('罐宽、管宽、球径的区间与取值层共用一份——各写一遍会「拖到头了还在变小」', () => {
    const bounds = [
      ['tankWidth', GAUGE_SIZE_BOUNDS.tankWidth],
      ['tubeWidth', GAUGE_SIZE_BOUNDS.tubeWidth],
      ['bulbSize', GAUGE_SIZE_BOUNDS.bulbSize],
    ] as const
    const drift = bounds
      .map(([key, bound]) => ({
        key,
        panel: [
          subField('geometry', key)?.min,
          subField('geometry', key)?.max,
          subField('geometry', key)?.default,
        ],
        look: [bound.min, bound.max, bound.fallback],
      }))
      .filter((row) => row.panel.join() !== row.look.join())

    expect(drift).toEqual([])
  })

  /** 确认读数字号缺省值为哨兵零且范围正确。 */
  it('读数字号缺省是自适应那一档的哨兵零，不是某个具体字号', () => {
    expect(field('valueSize')?.default).toBe(0)
    expect(field('valueSize')?.min).toBe(0)
    expect(field('valueSize')?.max).toBe(200)
  })

  /** 确认千分位格式默认开启。 */
  it('千分位缺省是开着的——两个参考模块都走 toLocaleString 且没关分组', () => {
    expect(field('thousands')?.default).toBe(true)
  })

  /** 确认所有枚举字段的缺省值均属于自身选项集合。 */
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

  /** 确认所有枚举字段选项非空且取值唯一。 */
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

/** 校验清单枚举选项与选项定义表保持一致。 */
describe('仪表卡片的枚举档位来自那张取值表', () => {
  /** 确认各枚举字段选项直接对应取值表定义。 */
  it('清单摊的就是取值表本身，不是另手抄的一份', () => {
    expect(optionValues(field('layout'))).toEqual(
      GAUGE_LAYOUTS.map((option) => option.value),
    )
    expect(optionValues(field('shape'))).toEqual(
      GAUGE_SHAPES.map((option) => option.value),
    )
    expect(optionValues(field('fillStyle'))).toEqual(
      GAUGE_FILL_STYLES.map((option) => option.value),
    )
    expect(optionValues(field('readout'))).toEqual(
      GAUGE_READOUTS.map((option) => option.value),
    )
    expect(optionValues(field('readoutPlace'))).toEqual(
      GAUGE_READOUT_PLACES.map((option) => option.value),
    )
    expect(optionValues(field('unitPlace'))).toEqual(
      GAUGE_UNIT_PLACES.map((option) => option.value),
    )
    expect(optionValues(field('labelTone'))).toEqual(
      GAUGE_LABEL_TONES.map((option) => option.value),
    )
  })

  /** 确认标签位置枚举不含隐藏档位。 */
  it('标签位置四档，没有「隐藏」那一档——藏标签是把这一项的名称留空', () => {
    expect(optionValues(field('labelPlace'))).toEqual(
      GAUGE_LABEL_PLACES.map((option) => option.value),
    )
    expect(optionValues(field('labelPlace'))).not.toContain('hidden')
  })

  /** 确认列数选项值全部为字符串类型。 */
  it('列数的档值一律是字符串——写成数字判不中白名单，墙上静默少了列数', () => {
    const values = optionValues(field('columns'))

    expect(values).toEqual(GAUGE_COLUMNS.map((option) => option.value))
    expect(values.every((value) => typeof value === 'string')).toBe(true)
  })
})

/** 校验配置项的条件显示规则。 */
describe('仪表卡片的条件显示', () => {
  /** 确认指针、色标、目标和刻度细项的显示条件。 */
  it('仅在适用几何与开关下显示指针、色标、目标和刻度细项', () => {
    expect(field('indicator')?.when).toEqual({ key: 'shape', in: ['arc'] })
    expect(field('colorStops')?.when).toEqual({
      key: 'fillStyle',
      in: ['stops'],
    })
    expect(field('targetMark')?.when).toEqual({ key: 'shape', in: ['track'] })
    expect(field('targetLabel')?.when).toEqual({
      key: 'targetMark',
      in: [true],
    })
    expect(field('showPercent')?.when).toEqual({ key: 'shape', in: ['track'] })
    expect(subField('scale', 'tickCount')?.when).toEqual({
      key: 'ticks',
      in: [true],
    })
    expect(subField('scale', 'wanDigits')?.when).toEqual({
      key: 'wanFormat',
      in: [true],
    })
    expect(subField(GAUGE_ITEMS_KEY, 'target')?.when).toEqual({
      scope: 'root',
      key: 'shape',
      in: ['track'],
    })
  })

  /** 确认尺寸簇与刻度选项联动根层几何及排布配置。 */
  it('尺寸和轨道刻度跟随根层的几何选择', () => {
    const shapes = {
      thickness: ['arc', 'linear', 'track'],
      arcSpan: ['arc'],
      tankWidth: ['tank'],
      tubeWidth: ['thermometer'],
      bulbSize: ['thermometer'],
    }
    for (const [key, modes] of Object.entries(shapes)) {
      expect(subField('geometry', key)?.when).toEqual({
        scope: 'root',
        key: 'shape',
        in: modes,
      })
      expect(subField('geometry', key)?.help).toBeTruthy()
    }
    expect(subField('scale', 'ticks')?.when).toEqual({
      scope: 'root',
      key: 'shape',
      in: ['track', 'arc'],
    })
    expect(field('columns')?.when).toEqual({
      key: 'layout',
      in: ['auto', 'grid'],
    })
    for (const key of ['unitPlace', 'unitSize']) {
      expect(field(key)?.when).toEqual({
        key: 'readout',
        in: ['value', 'both'],
      })
    }
  })

  /** 确认阈值上界字段仅在区间运算模式下显示。 */
  it('规则行里的阈值上界仍按同级的运算符档露出来', () => {
    expect(subField('rules', 'value2')?.when).toEqual({
      key: 'op',
      in: ['between', 'outside'],
    })
  })
})

/** 校验仪表卡片的数据绑定槽声明。 */
describe('仪表卡片的绑定槽', () => {
  /** 确认绑定槽为单一数组槽并启用实体行钉住。 */
  it('只有一个数组槽，行钉在配置里的仪表上', () => {
    expect(manifest.bindings).toHaveLength(1)
    expect(slot()?.key).toBe(GAUGE_SLOT_KEY)
    expect(slot()?.dataType).toBe('number')
    expect(slot()?.isArray).toBe(true)
    expect(slot()?.isEntityPinned).toBe(true)
  })

  /** 确认数组子槽依次为 value 与 aux。 */
  it('两个子槽逐字对上：一个主读数 + 一个目标实际值', () => {
    expect((slot()?.arrayFields ?? []).map((item) => item.key)).toEqual([
      'value',
      'aux',
    ])
  })

  /** 确认绑定槽与子槽均未声明必填、时序或枚举映射。 */
  it('一个子槽都不必绑，也一个都不是时序槽、不带枚举映射', () => {
    const specs = [...manifest.bindings, ...(slot()?.arrayFields ?? [])]

    expect(specs.filter((item) => item.isRequired !== undefined)).toEqual([])
    expect(specs.filter((item) => item.isTimeSeries !== undefined)).toEqual([])
    expect(specs.filter((item) => item.enumMap !== undefined)).toEqual([])
  })
})

/** 校验依据配置派生的绑定行数量与标签。 */
describe('仪表卡片派生的绑点行', () => {
  /** 确认绑定行数随配置项数量变化且空配置返回零。 */
  it('行数跟着配置里的仪表走，一个都没有时给的是 0 而不是漏掉这个键', () => {
    expect(manifest.bindingRowCounts?.({})).toEqual({ [GAUGE_SLOT_KEY]: 0 })
    expect(
      manifest.bindingRowCounts?.({
        [GAUGE_ITEMS_KEY]: [{ label: '甲' }, { label: '乙' }],
      }),
    ).toEqual({ [GAUGE_SLOT_KEY]: 2 })
  })

  /** 确认脏条目仍计入绑定行数以保持索引稳定。 */
  it('脏行不丢：丢一个会让它之后每一条绑定改喂前一个，而界面上一切正常', () => {
    expect(
      manifest.bindingRowCounts?.({ [GAUGE_ITEMS_KEY]: [{}, '不是一行', 7] }),
    ).toEqual({ [GAUGE_SLOT_KEY]: 3 })
  })

  /** 确认绑定行标签映射到首个子槽字段并附带标识。 */
  it('行名挂在这一个仪表第一个子槽的 fieldKey 上，并带一份可核对的标识', () => {
    const labels = manifest.bindingRowLabels?.({
      [GAUGE_ITEMS_KEY]: [{ label: '瞬时流量', emitValue: 'flow-1' }],
    })

    expect(Object.keys(labels ?? {})).toEqual([`${GAUGE_SLOT_KEY}[0].value`])
    expect(labels?.[`${GAUGE_SLOT_KEY}[0].value`]).toEqual({
      title: expect.stringContaining('瞬时流量') as string,
      id: 'flow-1',
    })
  })

  /** 确认未配置名称的仪表按序号生成默认行标签。 */
  it('没配名称的仪表在绑点面板上仍按序号称呼，不是一串没有名字的行', () => {
    const labels = manifest.bindingRowLabels?.({
      [GAUGE_ITEMS_KEY]: [{ label: '' }, { label: '' }],
    })

    expect(labels?.[`${GAUGE_SLOT_KEY}[1].value`]).toEqual({
      title: '第 2 个仪表',
      id: '',
    })
  })
})

/** 校验清单自带的画布预览数据契约。 */
describe('仪表卡片的画布预览', () => {
  /** 确认预览配置与读数键名匹配且条目数相等。 */
  it('预览只提清单里有的键，且演示仪表数与演示读数对得上', () => {
    const config = manifest.preview?.config ?? {}
    const values = manifest.preview?.values ?? {}
    const gauges = config[GAUGE_ITEMS_KEY]
    const readings = values[GAUGE_SLOT_KEY]

    expect(Object.keys(config)).toEqual([GAUGE_ITEMS_KEY])
    expect(Object.keys(values)).toEqual([GAUGE_SLOT_KEY])
    expect(Array.isArray(gauges) && Array.isArray(readings)).toBe(true)
    expect((gauges as unknown[]).length).toBe((readings as unknown[]).length)
  })

  /** 确认预览读数数值落在对应量程区间内。 */
  it('演示读数落在演示量程里，画出来才是一条填了一多半的仪表', () => {
    const gauges = (manifest.preview?.config?.[GAUGE_ITEMS_KEY] ??
      []) as Record<string, unknown>[]
    const readings = (manifest.preview?.values?.[GAUGE_SLOT_KEY] ??
      []) as Record<string, unknown>[]
    const first = gauges[0] ?? {}
    const reading = readings[0] ?? {}

    expect(typeof reading.value).toBe('number')
    expect(Number(reading.value)).toBeGreaterThan(Number(first.min))
    expect(Number(reading.value)).toBeLessThan(Number(first.max))
  })
})
