/**
 * @fileoverview 验证日历热力清单的身份元信息、配置字段、时区校验、绑定槽声明与状态交互契约。
 */
import type { BindingSpec, BindingView, ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  CALENDAR_EMPTY_TEXT,
  DAY_SLOT_KEY,
  METRIC_ITEMS_KEY,
  metricFieldKey,
} from '../../../src/modules/calendar-heat/days'
import manifest from '../../../src/modules/calendar-heat/manifest'
import {
  CALENDAR_STYLES,
  CELL_GAP_DEFAULT,
  CELL_GAP_MAX,
  CELL_GAP_MIN,
  COLOR_SCALES,
  DAY_AGGREGATE_DEFAULT,
  DAY_AGGREGATES,
  MAX_METRICS,
} from '../../../src/modules/calendar-heat/options'
import { CALENDAR_HEAT_PRESETS } from '../../../src/modules/calendar-heat/presets'
import { GROUP } from '../../../src/shared/chart/chart-config'

const SCHEMA = manifest.configSchema // 模块配置字段定义列表
const TOP_KEYS = SCHEMA.map((item) => item.key) // 顶层配置键名列表

/**
 * 查找指定键名的顶层配置字段定义。
 * @param key 顶层字段键名
 */
function field(key: string): ConfigField | undefined {
  return SCHEMA.find((item) => item.key === key)
}

/** 获取指标数组项的子字段定义列表。 */
function itemFields(): readonly ConfigField[] {
  return field(METRIC_ITEMS_KEY)?.itemSchema ?? []
}

/**
 * 查找指标项中指定键名的子字段定义。
 * @param key 子字段键名
 */
function itemField(key: string): ConfigField | undefined {
  return itemFields().find((item) => item.key === key)
}

/**
 * 提取枚举字段的选项取值列表。
 * @param target 目标配置字段定义
 */
function optionValues(target: ConfigField | undefined): unknown[] {
  return (target?.options ?? []).map((option) => option.value)
}

/** 查找日历热力的绑定槽声明。 */
function slot(): BindingSpec | undefined {
  return manifest.bindings.find((spec) => spec.key === DAY_SLOT_KEY)
}

/**
 * 构造指定历史分桶时区的归档绑定视图。
 * @param timezone 绑定配置中的时区标识
 */
function archiveBinding(timezone: string): BindingView {
  return {
    id: 'b1',
    fieldKey: 'dayValues[0].series',
    sourceKind: 'archive',
    nodeKey: 's1:p1',
    staticValueJson: null,
    computeJson: null,
    detailJson: { nodeKey: 's1:p1', range: {}, timezone },
    transformJson: null,
  }
}

/** 验证清单身份信息、默认尺寸、内容键与预览数据。 */
describe('身份与出厂形状', () => {
  /** 验证模块类型、图标与分类声明。 */
  it('类型与目录名逐字相等，图标是仓里已有的那一个', () => {
    expect(manifest.type).toBe('calendar-heat')
    expect(manifest.icon).toBe('calendar')
    expect(manifest.category).toBe('图表')
  })

  /** 验证模块默认尺寸与最小尺寸字段。 */
  it('初始尺寸用本仓那四个键，不是参考仓的 w/h', () => {
    expect(manifest.defaultSize).toEqual({
      width: 480,
      height: 300,
      minWidth: 240,
      minHeight: 160,
    })
  })

  /** 验证模块描述涵盖时区、归并与触顶说明。 */
  it('描述交代了时区、归并与触顶这三条坑', () => {
    const text = manifest.description ?? ''

    expect(text.length).toBeGreaterThanOrEqual(60)
    expect(text).toContain('时区')
    expect(text).toContain('归')
    expect(text).toContain('触顶')
  })

  /** 验证内容键清单覆盖指标、时区与色阶量程。 */
  it('内容键覆盖指标、时区与色阶量程', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      METRIC_ITEMS_KEY,
      'emptyText',
      'timezone',
      'minValue',
      'maxValue',
    ])
  })

  /** 验证预设集合与预览配置键匹配清单声明。 */
  it('预设整套挂在清单上，画布演示只提清单里有的键', () => {
    expect(manifest.configPresets).toBe(CALENDAR_HEAT_PRESETS)
    expect(Object.keys(manifest.preview?.config ?? {})).toEqual([
      METRIC_ITEMS_KEY,
    ])
    expect(Object.keys(manifest.preview?.values ?? {})).toEqual([DAY_SLOT_KEY])
  })

  /** 验证预览数据包含多点时序伴生字段。 */
  it('演示值带着序列伴生键，缩略图才画得出格子', () => {
    const rows = manifest.preview?.values?.[DAY_SLOT_KEY]
    const first = Array.isArray(rows) ? rows[0] : undefined
    const points =
      typeof first === 'object' && first !== null
        ? (first as Record<string, unknown>).seriesPoints
        : undefined

    expect(Array.isArray(points)).toBe(true)
    expect((Array.isArray(points) ? points : []).length).toBeGreaterThan(1)
  })
})

/** 验证配置字段分组、类型、校验与默认值约束。 */
describe('配置字段', () => {
  /** 验证字段分组名限定在标准图表分组内。 */
  it('分段名只用图表族那八个，不另造近义分段', () => {
    const allowed = new Set<string>(Object.values(GROUP))
    const stray = SCHEMA.filter(
      (item) => item.group !== undefined && !allowed.has(item.group),
    ).map((item) => item.key)

    expect(stray).toEqual([])
  })

  /** 验证配置项不包含由绑定持有的时间范围字段。 */
  it('没有「时间范围」这一项：窗口住在每条绑定上，模块改不了它', () => {
    expect(TOP_KEYS).not.toContain('rangeMonths')
    expect(TOP_KEYS).not.toContain('lastWindow')
  })

  /** 验证样式与色阶枚举选项与模块取值表一致。 */
  it('两个整块枚举的档位取自本模块那两张取值表', () => {
    expect(optionValues(field('chartStyle'))).toEqual(
      CALENDAR_STYLES.map((option) => option.value),
    )
    expect(optionValues(field('colorScale'))).toEqual(
      COLOR_SCALES.map((option) => option.value),
    )
  })

  /** 验证色阶上下限字段无默认值以区分留空与零。 */
  it('色阶两个端点刻意没有缺省：留空 = 按数据自动定', () => {
    expect(field('minValue')?.default).toBeUndefined()
    expect(field('maxValue')?.default).toBeUndefined()
  })

  /** 验证色阶上下限字段类型为数字输入框。 */
  it('色阶端点是数字框不是滑杆：滑杆表达不出「留空」', () => {
    expect(field('minValue')?.type).toBe('number')
    expect(field('maxValue')?.type).toBe('number')
  })

  /** 验证格缝范围与默认值引用共用常量。 */
  it('格缝的区间与缺省与渲染侧共用一份常量', () => {
    expect(field('cellGap')?.min).toBe(CELL_GAP_MIN)
    expect(field('cellGap')?.max).toBe(CELL_GAP_MAX)
    expect(field('cellGap')?.default).toBe(CELL_GAP_DEFAULT)
  })

  /** 验证时区字段默认留空且类型为字符串。 */
  it('时区出厂留空 = 跟浏览器本地走，不预设某个城市', () => {
    expect(field('timezone')?.default).toBe('')
    expect(field('timezone')?.type).toBe('string')
  })

  /** 验证配置校验拒绝无效 IANA 时区标识。 */
  it('时区提示要求与历史分桶一致，非法 IANA 时区不能通过配置校验', () => {
    expect(field('timezone')?.help).toContain('分桶时区')
    expect(manifest.validateConfig?.({ timezone: 'Asia/Shanghai' })).toEqual([])
    expect(manifest.validateConfig?.({ timezone: 'Mars/Olympus' })).toEqual([
      '时区必须填写有效的 IANA 时区',
    ])
  })

  /** 验证绑定校验要求显式分桶时区与模块时区一致。 */
  it('显式历史分桶时区必须与模块时区一致', () => {
    expect(
      manifest.validateBindings?.({ timezone: 'Asia/Shanghai' }, [
        archiveBinding('Asia/Shanghai'),
      ]),
    ).toEqual([])
    expect(
      manifest.validateBindings?.({ timezone: 'Asia/Shanghai' }, [
        archiveBinding('UTC'),
      ]),
    ).toEqual(['点位历史分桶时区 UTC 必须与模块时区 Asia/Shanghai 一致'])
    expect(manifest.validateBindings?.({}, [archiveBinding('UTC')])).toEqual([
      '模块时区必须显式设为点位历史分桶时区 UTC',
    ])
    expect(
      manifest.validateBindings?.({ timezone: 'Asia/Shanghai' }, [
        archiveBinding('Mars/Olympus'),
      ]),
    ).toEqual([])
  })

  /** 验证空态文案默认值复用取值层常量。 */
  it('空态文案的出厂值就是取值层那句兜底', () => {
    expect(field('emptyText')?.default).toBe(CALENDAR_EMPTY_TEXT)
  })

  /** 验证指标数组类型、项数边界与标题字段。 */
  it('指标列表出厂给一项、封顶四项，行标题按名称走', () => {
    const items = field(METRIC_ITEMS_KEY)

    expect(items?.type).toBe('array')
    expect(items?.minItems).toBe(1)
    expect(items?.maxItems).toBe(MAX_METRICS)
    expect(items?.itemLabelKey).toBe('name')
    expect(Array.isArray(items?.default)).toBe(true)
  })

  /** 验证指标项包含四个预期子字段及其顺序。 */
  it('行内四个子字段就是名称、单位、小数位与逐日归并', () => {
    expect(itemFields().map((item) => item.key)).toEqual([
      'name',
      'unit',
      'precision',
      'dayAggregate',
    ])
  })

  /** 验证逐日归并选项与默认值取自模块取值表。 */
  it('逐日归并是逐张可配的，档位取自那张取值表', () => {
    expect(optionValues(itemField('dayAggregate'))).toEqual(
      DAY_AGGREGATES.map((option) => option.value),
    )
    expect(itemField('dayAggregate')?.default).toBe(DAY_AGGREGATE_DEFAULT)
  })

  /** 验证指标小数位无默认值且限定在有效范围内。 */
  it('行内小数位刻意没有缺省：留空 = 跟随缺省那一档', () => {
    expect(itemField('precision')?.default).toBeUndefined()
    expect(itemField('precision')?.min).toBe(0)
    expect(itemField('precision')?.max).toBe(6)
  })
})

/** 验证绑定槽结构、时序标记与交互开关声明。 */
describe('绑定与状态', () => {
  /** 验证唯一数组槽行钉在指标配置且仅含 series 子槽。 */
  it('唯一的数组槽行钉在配置里的指标上', () => {
    expect(slot()?.isArray).toBe(true)
    expect(slot()?.isEntityPinned).toBe(true)
    expect(slot()?.arrayFields?.map((item) => item.key)).toEqual(['series'])
  })

  /** 验证子槽声明为时序槽。 */
  it('那个子槽声明成时序槽，否则历史序列永远不会被取回', () => {
    expect(slot()?.arrayFields?.[0]?.isTimeSeries).toBe(true)
  })

  /** 验证绑定槽与子槽均未声明为必填。 */
  it('一个子槽都不给 isRequired，否则整块被浮层盖住、逐张状态白画', () => {
    const required = [slot(), ...(slot()?.arrayFields ?? [])].filter(
      (spec) => spec?.isRequired === true,
    )

    expect(required).toEqual([])
  })

  /** 验证绑定行数与标题随指标配置派生。 */
  it('行数与行标题都跟着配置里的指标走', () => {
    const config = { [METRIC_ITEMS_KEY]: [{ name: '能耗' }, {}] }

    expect(manifest.bindingRowCounts?.(config)).toEqual({ [DAY_SLOT_KEY]: 2 })
    expect(manifest.bindingRowLabels?.(config)[metricFieldKey(0)]?.title).toBe(
      '能耗',
    )
  })

  /** 验证空配置下绑定行数返回零并保留槽键。 */
  it('一张都没配时行数也给 0，不许把键漏掉', () => {
    expect(manifest.bindingRowCounts?.({})).toEqual({ [DAY_SLOT_KEY]: 0 })
  })

  /** 验证自管状态展示、图元上抛与整块点击开关。 */
  it('逐张状态由模块自己写在标题上，整块可点与图元上抛同时开', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBe(true)
  })
})
