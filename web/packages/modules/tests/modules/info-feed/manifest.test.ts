/**
 * @fileoverview 验证信息流清单的身份属性、列表式绑定槽、字段预算、默认值、条件显示规则与画布预览契约。
 */
import type { BindingSpec, ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { FEED_SLOT_KEY } from '../../../src/modules/info-feed/feed'
import manifest from '../../../src/modules/info-feed/manifest'

const SCHEMA = manifest.configSchema // 信息流顶层配置字段清单
const TOP_KEYS = new Set(SCHEMA.map((field) => field.key)) // 顶层字段键集合

/**
 * 按键名查找顶层配置字段。
 * @param key 顶层字段键名
 */
function field(key: string): ConfigField | undefined {
  return SCHEMA.find((item) => item.key === key)
}

/** 返回级别色板行内配置字段列表。 */
function levelFields(): readonly ConfigField[] {
  return field('levels')?.itemSchema ?? []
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

/** 返回清单声明的首个绑定槽。 */
function slot(): BindingSpec | undefined {
  return manifest.bindings[0]
}

/**
 * 将未知值收敛为数组。
 * @param value 待转换值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 将未知值收敛为普通对象记录。
 * @param value 待转换值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** 返回主绑定槽下的全部子槽定义。 */
function subSlots(): readonly BindingSpec[] {
  return slot()?.arrayFields ?? []
}

/** 验证权重字段无默认值且仅在开启排序后显示。 */
it('未指定权重时沿用运行态内置级别排序，仅开启排序后提供权重输入', () => {
  const rank = levelFields().find((item) => item.key === 'rank')
  expect(rank).not.toHaveProperty('default')
  expect(rank?.when).toEqual({ scope: 'root', key: 'sortByRank', in: [true] })
})

/** 验证信息流清单的身份、内容键、尺寸与交互能力声明。 */
describe('信息流清单的身份', () => {
  /** 验证模块标识、分类、图标与统一外框声明。 */
  it('是数据类的展示模块，吃平台那套统一卡片外观', () => {
    expect(manifest.type).toBe('info-feed')
    expect(manifest.displayName).toBe('信息流')
    expect(manifest.category).toBe('数据')
    expect(manifest.icon).toBe('activity')
    expect(manifest.chrome).toBeUndefined()
    expect(manifest.chromeConfigurable).toBeUndefined()
    expect(manifest.unsupportedChromeKeys).toBeUndefined()
  })

  /** 验证内容键清单防止外观操作覆盖业务内容。 */
  it('级别映射与排序策略属于内容，不允许被外观写入覆盖', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      'emptyText',
      'levels',
      'sortByRank',
    ])
  })

  /** 验证默认尺寸与最小尺寸限制。 */
  it('默认尺寸摆得下几条信息，最小尺寸仍留得住一条', () => {
    expect(manifest.defaultSize).toEqual({
      width: 400,
      height: 260,
      minWidth: 160,
      minHeight: 96,
    })
  })

  /** 验证模块自管状态展示与点击交互声明。 */
  it('自己交代条目的取数状态，并按条目上抛联动值', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBe(true)
    expect(manifest.interactionEvents).toBeUndefined()
  })
})

/** 验证信息流采用非钉实体的列表式绑定槽。 */
describe('信息流的绑定槽是列表式的', () => {
  /** 验证绑定槽未声明钉实体及行数/行名派生回调。 */
  it('刻意不是钉实体档：两个标记一个都不给', () => {
    expect(slot()?.isEntityPinned).toBeUndefined()
    expect(manifest.bindingRowCounts).toBeUndefined()
    expect(manifest.bindingRowLabels).toBeUndefined()
  })

  /** 验证唯一数组绑定槽包含三个约定子槽。 */
  it('只有一个数组槽，三个子槽逐字对上', () => {
    expect(manifest.bindings).toHaveLength(1)
    expect(slot()?.key).toBe(FEED_SLOT_KEY)
    expect(slot()?.label).toBe('信息流条目')
    expect(slot()?.dataType).toBe('string')
    expect(slot()?.isArray).toBe(true)
    expect(subSlots().map((item) => item.key)).toEqual([
      'level',
      'text',
      'time',
    ])
  })

  /** 验证全部子槽类型为文本且不附带枚举映射。 */
  it('三个子槽都收文本：级别与时间都原样直通，不在这里换算', () => {
    expect(subSlots().map((item) => item.dataType)).toEqual([
      'string',
      'string',
      'string',
    ])
    expect(subSlots().filter((item) => item.enumMap !== undefined)).toEqual([])
  })

  /** 验证绑定槽及子槽均不声明必填或时序标志。 */
  it('一个子槽都不必绑，也一个都不是时序槽', () => {
    const specs = [...manifest.bindings, ...subSlots()]

    expect(specs.filter((item) => item.isRequired !== undefined)).toEqual([])
    expect(specs.filter((item) => item.isTimeSeries !== undefined)).toEqual([])
  })
})

/** 验证信息流配置字段数量、类型与嵌套深度预算。 */
describe('信息流的字段预算', () => {
  /** 验证顶层二十个字段顺序及唯一性。 */
  it('顶层二十个字段，键唯一且就是这一串', () => {
    expect(SCHEMA.map((item) => item.key)).toEqual([
      'title',
      'emptyText',
      'showDot',
      'dotSize',
      'dotGlow',
      'pulseDanger',
      'showLevel',
      'levelPill',
      'levelSize',
      'textSize',
      'showTime',
      'timeSize',
      'timePlace',
      'rowBorderStyle',
      'rowPadX',
      'rowPadY',
      'levels',
      'sortByRank',
      'autoScroll',
      'scrollSpeed',
    ])
    expect(TOP_KEYS.size).toBe(20)
  })

  /** 验证 levels 为唯一数组字段且不存在 items 配置项。 */
  it('没有配置侧的条目数组——条目全部来自绑定，级别色板是唯一一个数组字段', () => {
    const arrays = SCHEMA.filter((item) => item.type === 'array')

    expect(arrays.map((item) => item.key)).toEqual(['levels'])
    expect(TOP_KEYS.has('items')).toBe(false)
  })

  /** 验证全部顶层字段均为平铺结构不包含对象簇。 */
  it('一个簇都没有：十八个字段全是平铺的，没有整块覆盖那回事', () => {
    expect(SCHEMA.filter((item) => item.type === 'object')).toEqual([])
    expect(SCHEMA.filter((item) => item.fields !== undefined)).toEqual([])
  })

  /** 验证级别色板行包含四个唯一子字段。 */
  it('级别色板每条四个子键，键唯一', () => {
    const keys = levelFields().map((item) => item.key)

    expect(keys).toEqual(['key', 'label', 'color', 'rank'])
    expect(new Set(keys).size).toBe(keys.length)
  })

  /** 验证不存在深度达到三层的容器字段。 */
  it('没有第三层容器字段——真降级时面板只是悄悄换成一个 JSON 文本框', () => {
    const depths = containerDepths(SCHEMA)

    expect(depths.length).toBeGreaterThan(0)
    expect(depths.filter((depth) => depth >= 3)).toEqual([])
  })
})

/** 验证信息流配置字段默认值与枚举约束。 */
describe('信息流的缺省', () => {
  /** 验证全部顶层字段均声明默认值。 */
  it('每个顶层字段都有缺省，摊得出一份完整配置', () => {
    const missing = SCHEMA.filter((item) => item.default === undefined).map(
      (item) => item.key,
    )

    expect(missing).toEqual([])
  })

  /** 验证色板仅 rank 无默认值且颜色默认为空串。 */
  it('色板的文字与颜色默认留空，权重按级别继承', () => {
    const missing = levelFields()
      .filter((item) => item.default === undefined)
      .map((item) => item.key)

    expect(missing).toEqual(['rank'])
    expect(levelFields().find((item) => item.key === 'color')?.default).toBe('')
  })

  /** 验证尺寸类字段默认值与取值区间。 */
  it('尺寸类字段的缺省与区间逐字对上参考观感', () => {
    const bounds = ['dotSize', 'dotGlow', 'levelSize', 'textSize', 'timeSize']
      .map(field)
      .map((item) => [item?.key, item?.default, item?.min, item?.max])

    expect(bounds).toEqual([
      ['dotSize', 8, 4, 24],
      ['dotGlow', 6, 0, 24],
      ['levelSize', 12, 10, 32],
      ['textSize', 13, 10, 32],
      ['timeSize', 12, 10, 32],
    ])
  })

  /** 验证行内边距字段默认值与取值区间。 */
  it('行内边距的缺省与区间逐字对上参考观感', () => {
    const pads = ['rowPadX', 'rowPadY']
      .map(field)
      .map((item) => [item?.key, item?.default, item?.min, item?.max])

    expect(pads).toEqual([
      ['rowPadX', 4, 0, 24],
      ['rowPadY', 7, 0, 24],
    ])
  })

  /** 验证显隐开关、排序开关、空态文案与分隔线默认值。 */
  it('三个开关缺省全开，空态文案与分隔线各有一句缺省', () => {
    expect([
      field('showDot')?.default,
      field('showLevel')?.default,
      field('showTime')?.default,
      field('sortByRank')?.default,
    ]).toEqual([true, true, true, false])
    expect(field('emptyText')?.default).toBe('暂无信息')
    expect(field('rowBorderStyle')?.default).toBe('dotted')
    expect(field('levels')?.default).toEqual([])
  })

  /** 验证每个枚举字段默认值均在其选项列表中。 */
  it('每个枚举字段的缺省都落在自己的选项里', () => {
    const stray = SCHEMA.filter((item) => item.type === 'enum').filter(
      (item) =>
        !(item.options ?? []).some((option) => option.value === item.default),
    )

    const enums = SCHEMA.filter((item) => item.type === 'enum')

    expect(stray.map((item) => item.key)).toEqual([])
    expect(enums.map((item) => item.key)).toEqual([
      'timePlace',
      'rowBorderStyle',
    ])
  })

  /** 验证每个枚举字段选项非空且取值唯一。 */
  it('每个枚举字段都真给了选项，且取值不重复', () => {
    const broken = SCHEMA.filter((item) => item.type === 'enum')
      .map((item) => (item.options ?? []).map((option) => option.value))
      .filter(
        (values) =>
          values.length === 0 || new Set(values).size !== values.length,
      )

    expect(broken).toEqual([])
  })
})

/** 验证信息流字段条件显示规则合法。 */
describe('信息流的条件显示', () => {
  /** 验证各细分外观字段受对应开关控制显示。 */
  it('尺寸与位置只在对应的开关开着时露出来', () => {
    const gated = SCHEMA.filter((item) => item.when !== undefined).map(
      (item) => [item.key, item.when?.key],
    )

    expect(gated).toEqual([
      ['dotSize', 'showDot'],
      ['dotGlow', 'showDot'],
      ['pulseDanger', 'showDot'],
      ['levelPill', 'showLevel'],
      ['levelSize', 'showLevel'],
      ['timeSize', 'showTime'],
      ['timePlace', 'showTime'],
      ['scrollSpeed', 'autoScroll'],
    ])
  })

  /** 验证所有顶层条件显示引用存在的同级字段。 */
  it('每条条件显示都指着一个真存在的同级字段', () => {
    const dangling = SCHEMA.filter((item) => item.when !== undefined)
      .filter((item) => !TOP_KEYS.has(item.when?.key ?? ''))
      .map((item) => item.key)

    expect(dangling).toEqual([])
  })

  /** 验证色板行内文案与权重字段按根级开关显示。 */
  it('级别文字和排序权重随模块开关显示，色值始终可配置', () => {
    const byKey = new Map(levelFields().map((item) => [item.key, item.when]))
    expect(byKey.get('label')).toEqual({
      scope: 'root',
      key: 'showLevel',
      in: [true],
    })
    expect(byKey.get('rank')).toEqual({
      scope: 'root',
      key: 'sortByRank',
      in: [true],
    })
    expect(byKey.get('color')).toBeUndefined()
  })
})

/** 验证画布预览示例数据契约。 */
describe('信息流的画布预览', () => {
  /** 验证预览仅提供演示绑定值而不覆写配置。 */
  it('只提演示条目，不提演示配置', () => {
    const values = manifest.preview?.values ?? {}

    expect(manifest.preview?.config).toBeUndefined()
    expect(Object.keys(values)).toEqual([FEED_SLOT_KEY])
  })

  /** 验证演示条目共三条且均包含三个子槽键。 */
  it('演示条目三条，每条都写全三个子槽', () => {
    const shapes = asArray(manifest.preview?.values?.[FEED_SLOT_KEY]).map(
      (row) => Object.keys(asRecord(row)).join(),
    )

    expect(shapes).toEqual([
      'level,text,time',
      'level,text,time',
      'level,text,time',
    ])
  })
})
