/**
 * @fileoverview 验证数据表格清单的身份信息、配置字段约束、绑定槽位与交互标志。
 */
import { styleKeysOf, type BindingSpec, type ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  CELL_SLOT_KEY,
  TABLE_COLUMNS_KEY,
  TABLE_EMPTY_TEXT,
  TABLE_ROWS_KEY,
  TABLE_RULES_KEY,
} from '../../../src/modules/data-table/cells'
import { NAME_HEADER_DEFAULT } from '../../../src/modules/data-table/look'
import manifest from '../../../src/modules/data-table/manifest'
import {
  TABLE_ALIGNS,
  TABLE_COLUMN_KEYS,
  TABLE_DENSITIES,
  TABLE_GRID_LINES,
  TABLE_MAX_ROWS_CAP,
  TABLE_PRECISION_MAX,
  TABLE_TONES,
} from '../../../src/modules/data-table/options'
import { DATA_TABLE_PRESETS } from '../../../src/modules/data-table/presets'

const SCHEMA = manifest.configSchema // 表格配置清单
const TOP_KEYS = SCHEMA.map((item) => item.key) // 顶层配置键列表

/**
 * 按键名查找顶层配置字段定义。
 * @param key 配置字段键名
 */
function field(key: string): ConfigField | undefined {
  return SCHEMA.find((item) => item.key === key)
}

/** 读取列数组的子字段定义列表。 */
function columnFields(): readonly ConfigField[] {
  return field(TABLE_COLUMNS_KEY)?.itemSchema ?? []
}

/**
 * 提取枚举配置字段的选项值列表。
 * @param target 目标配置字段定义
 */
function optionValues(target: ConfigField | undefined): unknown[] {
  return (target?.options ?? []).map((option) => option.value)
}

/** 获取表格主绑定槽位定义。 */
function slot(): BindingSpec | undefined {
  return manifest.bindings.find((spec) => spec.key === CELL_SLOT_KEY)
}

/** 校验清单基础信息、默认尺寸、内容边界与预设引用。 */
describe('身份与出厂形状', () => {
  /** 校验模块类型、图标与分类标识。 */
  it('类型与目录名逐字相等，图标是仓里已有的那一个', () => {
    expect(manifest.type).toBe('data-table')
    expect(manifest.icon).toBe('table')
    expect(manifest.category).toBe('数据')
  })

  /** 校验模块初始尺寸与最小尺寸字段。 */
  it('初始尺寸用本仓那四个键，不是参考仓的 w/h', () => {
    expect(manifest.defaultSize).toEqual({
      width: 480,
      height: 320,
      minWidth: 200,
      minHeight: 120,
    })
  })

  /** 校验模块描述说明关键契约。 */
  it('描述交代了两条不对称与逐格四档', () => {
    const text = manifest.description ?? ''

    expect(text.length).toBeGreaterThanOrEqual(60)
    expect(text).toContain('列键')
    expect(text).toContain('下标')
    expect(text).toContain('四档')
  })

  /** 校验内容键与样式键边界分离。 */
  it('内容键包含数据格式，外观写入不得改变数值口径', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      'nameHeader',
      TABLE_COLUMNS_KEY,
      TABLE_ROWS_KEY,
      'precision',
      'emptyText',
      'maxRows',
      TABLE_RULES_KEY,
    ])
    expect(manifest.contentKeys?.every((key) => TOP_KEYS.includes(key))).toBe(
      true,
    )
    expect(styleKeysOf(manifest)).not.toContain('precision')
    expect(styleKeysOf(manifest)).not.toContain('maxRows')
    expect(styleKeysOf(manifest)).toContain('grouping')
  })

  /** 校验预设与预览数据挂接在清单上。 */
  it('预设整套挂在清单上，画布演示只提清单里有的键', () => {
    expect(manifest.configPresets).toBe(DATA_TABLE_PRESETS)
    expect(Object.keys(manifest.preview?.config ?? {})).toEqual([
      TABLE_ROWS_KEY,
      TABLE_COLUMNS_KEY,
    ])
    expect(Object.keys(manifest.preview?.values ?? {})).toEqual([CELL_SLOT_KEY])
  })
})

/** 校验配置字段枚举来源、显隐条件与默认值。 */
describe('配置字段', () => {
  /** 校验枚举选项与共享取值表一致。 */
  it('三个枚举的档位取自本模块那几张取值表', () => {
    expect(optionValues(field('density'))).toEqual(
      TABLE_DENSITIES.map((item) => item.value),
    )
    expect(optionValues(field('gridLines'))).toEqual(
      TABLE_GRID_LINES.map((item) => item.value),
    )
    expect(optionValues(field('nameTone'))).toEqual(
      TABLE_TONES.map((item) => item.value),
    )
  })

  /** 校验表头相关配置仅在显示表头时出现。 */
  it('表头文案、字号与固定开关只在表头显示时出现', () => {
    for (const key of ['nameHeader', 'headerSticky', 'headSize']) {
      expect(field(key)?.when).toEqual({ key: 'showHeader', in: [true] })
    }
  })

  /** 校验空态文案默认值与常量一致。 */
  it('空态文案的出厂值就是取值层那句兜底', () => {
    expect(field('emptyText')?.default).toBe(TABLE_EMPTY_TEXT)
  })

  /** 校验行名列表头默认值与共享常量一致。 */
  it('行名列表头的出厂值与形态层共用一份常量', () => {
    expect(field('nameHeader')?.default).toBe(NAME_HEADER_DEFAULT)
  })

  /** 校验行数上限默认值与最大值约束。 */
  it('行数上限出厂 0（不限），上界与取值层共用一份常量', () => {
    expect(field('maxRows')?.default).toBe(0)
    expect(field('maxRows')?.max).toBe(TABLE_MAX_ROWS_CAP)
  })

  /** 校验默认行列包含初始条目和标签键。 */
  it('行与列都出厂给一项：空列表时模块是一块看着像坏了的白板', () => {
    expect(field(TABLE_ROWS_KEY)?.default).toEqual([{ name: '第 1 行' }])
    expect(field(TABLE_COLUMNS_KEY)?.default).toEqual([
      { key: 'c1', name: '数值', align: 'right' },
    ])
    expect(field(TABLE_ROWS_KEY)?.itemLabelKey).toBe('name')
    expect(field(TABLE_COLUMNS_KEY)?.itemLabelKey).toBe('name')
  })

  /** 校验列子字段集合与百分比细轨默认值。 */
  it('列配置包含绑定、格式与布局字段，百分比细轨默认关闭', () => {
    expect(columnFields().map((item) => item.key)).toEqual([
      'key',
      'name',
      'unit',
      'precision',
      'showPercentRail',
      'align',
      'width',
    ])
    expect(
      columnFields().find((item) => item.key === 'showPercentRail'),
    ).toMatchObject({
      type: 'boolean',
      default: false,
    })
  })

  /** 校验列键与对齐方式选项来自共享取值表。 */
  it('列键与对齐的档位取自取值表，列键出厂 c1', () => {
    const key = columnFields().find((item) => item.key === 'key')

    expect(optionValues(key)).toEqual(TABLE_COLUMN_KEYS.map((c) => c.value))
    expect(key?.default).toBe('c1')
    expect(
      optionValues(columnFields().find((item) => item.key === 'align')),
    ).toEqual(TABLE_ALIGNS.map((item) => item.value))
  })

  /** 校验列级小数位无默认值以支持继承整表设置。 */
  it('列内小数位是数字框且刻意没有缺省：留空 = 跟随整块', () => {
    const precision = columnFields().find((item) => item.key === 'precision')

    expect(precision?.type).toBe('number')
    expect(precision).not.toHaveProperty('default')
    expect(precision?.max).toBe(TABLE_PRECISION_MAX)
  })

  /** 校验整表小数位具有默认值和上界约束。 */
  it('整块小数位有缺省，与列内那一档区分得开', () => {
    expect(field('precision')?.default).toBe(2)
    expect(field('precision')?.max).toBe(TABLE_PRECISION_MAX)
  })

  /** 校验值规则字段归属规则分组。 */
  it('值规则摆在规则分段里，键与共用那一份一致', () => {
    expect(field(TABLE_RULES_KEY)?.group).toBe('规则')
    expect(field(TABLE_RULES_KEY)?.type).toBe('array')
  })
})

/** 校验表格绑定槽位声明与行列辅助回调。 */
describe('绑定槽', () => {
  /** 校验表格仅声明一个固定行数组绑定槽。 */
  it('唯一的数组槽行钉在配置里的行上', () => {
    expect(slot()?.isArray).toBe(true)
    expect(slot()?.isEntityPinned).toBe(true)
    expect(manifest.bindings).toHaveLength(1)
  })

  /** 校验子槽键与列键取值表一致。 */
  it('八个固定列子槽逐字对上取值表', () => {
    expect((slot()?.arrayFields ?? []).map((item) => item.key)).toEqual(
      TABLE_COLUMN_KEYS.map((column) => column.value),
    )
  })

  /** 校验列子槽均不设置为必填。 */
  it('一个子槽都不给 isRequired', () => {
    const required = (slot()?.arrayFields ?? []).filter(
      (item) => item.isRequired === true,
    )

    expect(required).toEqual([])
  })

  /** 校验表格绑定槽不声明时序属性。 */
  it('表格没有历史序列，不声明时序槽', () => {
    expect(slot()?.isTimeSeries).toBeUndefined()
  })

  /** 校验绑定行数与行标题回调读取配置行列表。 */
  it('行数与行标题都跟着配置里的行走', () => {
    const config = { [TABLE_ROWS_KEY]: [{ name: '甲' }, { name: '乙' }] }

    expect(manifest.bindingRowCounts?.(config)).toEqual({ [CELL_SLOT_KEY]: 2 })
    expect(
      Object.values(manifest.bindingRowLabels?.(config) ?? {}).map(
        (label) => label.title,
      ),
    ).toEqual(['甲', '乙'])
  })

  /** 校验空配置下绑定行数回调返回零。 */
  it('一行都没配时行数也给 0，不许把键漏掉', () => {
    expect(manifest.bindingRowCounts?.({})).toEqual({ [CELL_SLOT_KEY]: 0 })
  })
})

/** 校验清单上的状态自管理与交互标志。 */
describe('状态与交互', () => {
  /** 校验四档状态由模块管理且同时支持行联动与整块点击。 */
  it('四档由模块自己逐格交代，整块可点与行点击同时开', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBe(true)
  })
})
