/**
 * @fileoverview 校验构成环图模块清单的身份元信息、配置字段约束、条件显示规则与数据绑定声明。
 */
import type { BindingSpec, ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/pie-chart/manifest'
import {
  PIE_CENTER_TEXTS,
  PIE_INNER_RADIUS_DEFAULT,
  PIE_LEGEND_POSITIONS,
  PIE_OUTER_RADIUS_DEFAULT,
  PIE_RADIUS_MAX,
  PIE_RADIUS_MIN,
  PIE_STYLES,
} from '../../../src/modules/pie-chart/options'
import { PIE_CHART_PRESETS } from '../../../src/modules/pie-chart/presets'
import {
  PIE_EMPTY_TEXT,
  SLICE_ITEMS_KEY,
  SLICE_SLOT_KEY,
  sliceFieldKey,
} from '../../../src/modules/pie-chart/slices'
import { GROUP } from '../../../src/shared/chart/chart-config'

const SCHEMA = manifest.configSchema // 清单配置字段定义列表
const TOP_KEYS = SCHEMA.map((item) => item.key) // 顶层配置字段键名列表

/**
 * 按键名查找顶层配置字段定义。
 * @param key 配置字段键名
 */
function field(key: string): ConfigField | undefined {
  return SCHEMA.find((item) => item.key === key)
}

/** 获取扇区配置项的行内字段列表。 */
function itemFields(): readonly ConfigField[] {
  return field(SLICE_ITEMS_KEY)?.itemSchema ?? []
}

/**
 * 提取指定配置字段的可选值列表。
 * @param target 目标配置字段定义
 */
function optionValues(target: ConfigField | undefined): unknown[] {
  return (target?.options ?? []).map((option) => option.value)
}

/** 获取扇区读数绑定的槽位声明。 */
function slot(): BindingSpec | undefined {
  return manifest.bindings.find((spec) => spec.key === SLICE_SLOT_KEY)
}

/** 模块基础信息、尺寸与内容键声明测试。 */
describe('身份与出厂形状', () => {
  /** 校验模块类型、图标与分类标识。 */
  it('类型与目录名逐字相等，图标是仓里已有的那一个', () => {
    expect(manifest.type).toBe('pie-chart')
    expect(manifest.icon).toBe('chart-pie')
    expect(manifest.category).toBe('图表')
  })

  /** 校验默认宽高与最小尺寸声明。 */
  it('初始尺寸用本仓那四个键，不是参考仓的 w/h', () => {
    expect(manifest.defaultSize).toEqual({
      width: 360,
      height: 280,
      minWidth: 160,
      minHeight: 140,
    })
  })

  /** 校验模块描述说明归一口径与负值处理规则。 */
  it('描述交代了归一口径与负值这两条坑', () => {
    const text = manifest.description ?? ''

    expect(text.length).toBeGreaterThanOrEqual(60)
    expect(text).toContain('归一')
    expect(text).toContain('负值')
  })

  /** 校验内容键覆盖标题、扇区、空态、环心与数值口径字段。 */
  it('内容键覆盖数据、数值口径与环心单位', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      SLICE_ITEMS_KEY,
      'emptyText',
      'centerText',
      'centerUnit',
      'unit',
      'precision',
    ])
  })

  /** 校验预设引用与预览示例键名一致性。 */
  it('预设整套挂在清单上，画布演示只提清单里有的键', () => {
    expect(manifest.configPresets).toBe(PIE_CHART_PRESETS)
    expect(Object.keys(manifest.preview?.config ?? {})).toEqual([
      SLICE_ITEMS_KEY,
    ])
    expect(Object.keys(manifest.preview?.values ?? {})).toEqual([
      SLICE_SLOT_KEY,
    ])
  })
})

/** 配置字段分组、枚举、区间与显示条件测试。 */
describe('配置字段', () => {
  /** 校验配置分组均属于图表族标准分组。 */
  it('分段名只用图表族那八个，不另造近义分段', () => {
    const allowed = new Set<string>(Object.values(GROUP))
    const stray = SCHEMA.filter(
      (item) => item.group !== undefined && !allowed.has(item.group),
    ).map((item) => item.key)

    expect(stray).toEqual([])
  })

  /** 校验清单不包含直角坐标轴名称配置。 */
  it('饼图没有坐标轴，不摆那两个轴名', () => {
    expect(TOP_KEYS).not.toContain('xAxisName')
    expect(TOP_KEYS).not.toContain('yAxisName')
  })

  /** 校验图表样式与环心读数枚举来源一致。 */
  it('两个枚举的档位取自本模块那两张取值表', () => {
    expect(optionValues(field('chartStyle'))).toEqual(
      PIE_STYLES.map((option) => option.value),
    )
    expect(optionValues(field('centerText'))).toEqual(
      PIE_CENTER_TEXTS.map((option) => option.value),
    )
  })

  /** 校验环心读数与内半径仅在具备中心区域的样式下显示。 */
  it('环心读数与内半径只在有中心区域的样式中出现', () => {
    for (const key of ['centerText', 'innerRadius']) {
      expect(field(key)?.when).toEqual({
        key: 'chartStyle',
        in: ['donut', 'raised', 'rose'],
      })
    }
  })

  /** 校验环心单位仅在合计或最大值模式下显示。 */
  it('环心单位只在合计或最大值模式中出现', () => {
    expect(field('centerUnit')?.when).toEqual({
      key: 'centerText',
      in: ['sum', 'max'],
    })
  })

  /** 校验外半径配置不设显示条件限制。 */
  it('外半径不带条件：实心饼也要能调大小', () => {
    expect(field('outerRadius')?.when).toBeUndefined()
  })

  /** 校验内外半径区间及默认值与选项常量一致。 */
  it('两个半径的区间与缺省与取值层共用一份常量', () => {
    expect(field('innerRadius')?.min).toBe(PIE_RADIUS_MIN)
    expect(field('innerRadius')?.max).toBe(PIE_RADIUS_MAX)
    expect(field('innerRadius')?.default).toBe(PIE_INNER_RADIUS_DEFAULT)
    expect(field('outerRadius')?.min).toBeGreaterThan(0)
    expect(field('outerRadius')?.default).toBe(PIE_OUTER_RADIUS_DEFAULT)
  })

  /** 校验空态默认文案与兜底常量一致。 */
  it('空态文案的出厂值就是取值层那句兜底', () => {
    expect(field('emptyText')?.default).toBe(PIE_EMPTY_TEXT)
  })

  /** 校验扇区列表类型为数组且至少保留一项。 */
  it('扇区列表出厂给一项，行标题按名称走', () => {
    const items = field(SLICE_ITEMS_KEY)

    expect(items?.type).toBe('array')
    expect(items?.minItems).toBe(1)
    expect(items?.itemLabelKey).toBe('name')
    expect(Array.isArray(items?.default)).toBe(true)
  })

  /** 校验行内小数位不设默认值并限定取值范围。 */
  it('行内小数位刻意没有缺省：留空 = 跟随整块', () => {
    const precision = itemFields().find((item) => item.key === 'precision')

    expect(precision?.default).toBeUndefined()
    expect(precision?.min).toBe(0)
    expect(precision?.max).toBe(6)
  })

  /** 校验行内小数位字段类型为数字输入框。 */
  it('行内小数位是数字框不是滑杆：滑杆表达不出「留空」', () => {
    const precision = itemFields().find((item) => item.key === 'precision')

    expect(precision?.type).toBe('number')
  })

  /** 校验图例配置默认开启。 */
  it('图例缺省开着：它是逐片四档唯一的承载面', () => {
    expect(field('showLegend')?.default).toBe(true)
  })

  /** 校验图例位置选项及默认值设置。 */
  it('右侧读数图例为可选样式，旧屏沿用底部图例默认值', () => {
    const legend = field('legendPosition')
    expect(legend?.default).toBe('bottom')
    expect(legend?.when).toEqual({ key: 'showLegend', in: [true] })
    expect(optionValues(legend)).toEqual(
      PIE_LEGEND_POSITIONS.map((option) => option.value),
    )
  })

  /** 校验扇区行内包含名称、颜色、单位与小数位四项。 */
  it('行内四个子字段就是名称、颜色、单位与小数位', () => {
    expect(itemFields().map((item) => item.key)).toEqual([
      'name',
      'color',
      'unit',
      'precision',
    ])
  })
})

/** 绑定槽位结构、行数派生与状态交互声明测试。 */
describe('绑定与状态', () => {
  /** 校验数组槽按配置扇区固定行并包含值子槽。 */
  it('唯一的数组槽行钉在配置里的扇区上', () => {
    expect(slot()?.isArray).toBe(true)
    expect(slot()?.isEntityPinned).toBe(true)
    expect(slot()?.arrayFields?.map((item) => item.key)).toEqual(['value'])
  })

  /** 校验绑定槽及其子槽均不标记为必填。 */
  it('一个子槽都不给 isRequired，否则整块被浮层盖住、逐片四档白画', () => {
    const required = [slot(), ...(slot()?.arrayFields ?? [])].filter(
      (spec) => spec?.isRequired === true,
    )

    expect(required).toEqual([])
  })

  /** 校验绑定槽不声明为时序槽。 */
  it('饼图没有历史序列，不声明时序槽', () => {
    expect(slot()?.isTimeSeries).toBeUndefined()
  })

  /** 校验绑定行数与行标题随扇区配置派生。 */
  it('行数与行标题都跟着配置里的扇区走', () => {
    const config = { [SLICE_ITEMS_KEY]: [{ name: '光伏' }, {}] }

    expect(manifest.bindingRowCounts?.(config)).toEqual({ [SLICE_SLOT_KEY]: 2 })
    expect(manifest.bindingRowLabels?.(config)[sliceFieldKey(0)]?.title).toBe(
      '光伏',
    )
  })

  /** 校验未配置扇区时行数仍返回零。 */
  it('一片都没配时行数也给 0，不许把键漏掉', () => {
    expect(manifest.bindingRowCounts?.({})).toEqual({ [SLICE_SLOT_KEY]: 0 })
  })

  /** 校验状态自持展示与点击交互开关均为开启。 */
  it('四档由模块自己在图例上交代，整块可点与图元上抛同时开', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBe(true)
  })
})
