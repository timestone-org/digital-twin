/**
 * @fileoverview 验证对比柱图清单的身份元信息、配置字段、绑定槽声明与状态交互契约。
 */
import { styleKeysOf, type BindingSpec, type ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  BAR_EMPTY_TEXT,
  BAR_ITEMS_KEY,
  BAR_SERIES_FIELD,
  BAR_SLOT_KEY,
  BAR_VALUE_FIELD,
} from '../../../src/modules/bar-chart/bars'
import manifest from '../../../src/modules/bar-chart/manifest'
import {
  BAR_AXES,
  BAR_PLOTS,
  BAR_RADIUS_MAX,
  BAR_RADIUS_MIN,
  BAR_STYLES,
  BAR_VALUE_SOURCES,
  BAR_WIDTH_MAX,
  BAR_WIDTH_MIN,
} from '../../../src/modules/bar-chart/options'
import { BAR_CHART_PRESETS } from '../../../src/modules/bar-chart/presets'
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

/** 获取数据组数组项的子字段定义列表。 */
function itemFields(): readonly ConfigField[] {
  return field(BAR_ITEMS_KEY)?.itemSchema ?? []
}

/**
 * 查找数据组项中指定键名的子字段定义。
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

/** 查找对比柱图的绑定槽声明。 */
function slot(): BindingSpec | undefined {
  return manifest.bindings.find((spec) => spec.key === BAR_SLOT_KEY)
}

/** 验证清单身份信息、尺寸、内容键与预设引用。 */
describe('身份与出厂形状', () => {
  /** 验证模块类型、图标与分类声明。 */
  it('类型与目录名逐字相等，图标是仓里已有的那一个', () => {
    expect(manifest.type).toBe('bar-chart')
    expect(manifest.icon).toBe('chart-column')
    expect(manifest.category).toBe('图表')
  })

  /** 验证模块默认尺寸与最小尺寸字段。 */
  it('初始尺寸用本仓那四个键，不是参考仓的 w/h', () => {
    expect(manifest.defaultSize).toEqual({
      width: 420,
      height: 300,
      minWidth: 200,
      minHeight: 160,
    })
  })

  /** 验证模块描述涵盖关键语义说明。 */
  it('描述交代了两档类目轴、百分比分母与负值这三条坑', () => {
    const text = manifest.description ?? ''

    expect(text.length).toBeGreaterThanOrEqual(60)
    expect(text).toContain('类目轴')
    expect(text).toContain('分母')
    expect(text).toContain('负值')
  })

  /** 验证内容键清单覆盖数据与坐标语义字段。 */
  it('内容键覆盖数据、数值口径、坐标轴与参考线', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      BAR_ITEMS_KEY,
      'emptyText',
      'valueSource',
      'unit',
      'precision',
      'xAxisName',
      'yAxisName',
      'refLines',
    ])
  })

  /** 验证取数来源属于内容键而非观感键。 */
  it('取数来源算内容不算观感：AI 套一套观感翻不动它', () => {
    expect(styleKeysOf(manifest)).not.toContain('valueSource')
    expect(TOP_KEYS).toContain('valueSource')
  })

  /** 验证预设集合与预览配置键匹配清单声明。 */
  it('预设整套挂在清单上，画布演示只提清单里有的键', () => {
    expect(manifest.configPresets).toBe(BAR_CHART_PRESETS)
    expect(Object.keys(manifest.preview?.config ?? {})).toEqual([BAR_ITEMS_KEY])
    expect(Object.keys(manifest.preview?.values ?? {})).toEqual([BAR_SLOT_KEY])
  })
})

/** 验证顶层与行内配置字段约束及联动规则。 */
describe('配置字段', () => {
  /** 验证配置字段分组名限定在标准图表分组内。 */
  it('分段名只用图表族那八个，不另造近义分段', () => {
    const allowed = new Set<string>(Object.values(GROUP))
    const stray = SCHEMA.filter(
      (item) => item.group !== undefined && !allowed.has(item.group),
    ).map((item) => item.key)

    expect(stray).toEqual([])
  })

  /** 验证枚举选项与模块常量取值表一致。 */
  it('四个枚举的档位取自本模块那几张取值表，不手抄一遍', () => {
    expect(optionValues(field('chartStyle'))).toEqual(
      BAR_STYLES.map((option) => option.value),
    )
    expect(optionValues(field('valueSource'))).toEqual(
      BAR_VALUE_SOURCES.map((option) => option.value),
    )
    expect(optionValues(itemField('plot'))).toEqual(
      BAR_PLOTS.map((option) => option.value),
    )
    expect(optionValues(itemField('axis'))).toEqual(
      BAR_AXES.map((option) => option.value),
    )
  })

  /** 验证图表样式帮助文案说明百分比负值限制。 */
  it('图表样式提示说明百分比模式不接受负值', () => {
    expect(field('chartStyle')?.help).toContain('含负值的整列不显示占比')
  })

  /** 验证参考线与数值轴自适应字段的显示条件。 */
  it('固定量程模式隐藏无效的参考线或数值轴自适应', () => {
    const refLineStyles = BAR_STYLES.map((option) => option.value).filter(
      (value) => value !== 'percent',
    )
    const autoScaleStyles = refLineStyles.filter(
      (value) => value !== 'diverging',
    )

    expect(field('refLines')?.when).toEqual({
      key: 'chartStyle',
      in: refLineStyles,
    })
    expect(field('yScale')?.when).toEqual({
      key: 'chartStyle',
      in: autoScaleStyles,
    })
  })

  /** 验证柱宽与圆角范围与常量约束一致。 */
  it('柱宽与圆角的区间与取值表逐字相等，面板拖得到的渲染就不会夹回去', () => {
    expect(field('barWidth')?.min).toBe(BAR_WIDTH_MIN)
    expect(field('barWidth')?.max).toBe(BAR_WIDTH_MAX)
    expect(field('barRadius')?.min).toBe(BAR_RADIUS_MIN)
    expect(field('barRadius')?.max).toBe(BAR_RADIUS_MAX)
  })

  /** 验证柱宽与行精度字段不设置默认值。 */
  it('柱宽刻意没有缺省：给了 0 就再也分不出「没填」与「真的填了 0」', () => {
    expect(Object.keys(field('barWidth') ?? {})).not.toContain('default')
    expect(Object.keys(itemField('precision') ?? {})).not.toContain('default')
  })

  /** 验证空态文案默认值复用取值层常量。 */
  it('空态文案的缺省与取值层那一句是同一份，不各写一遍', () => {
    expect(field('emptyText')?.default).toBe(BAR_EMPTY_TEXT)
  })

  /** 验证非通栏字段均显式声明布局宽度跨度。 */
  it('紧凑控件逐个写了 span，缺席等于铺满整行', () => {
    const wide = new Set([BAR_ITEMS_KEY, 'title', 'palette', 'refLines'])
    const missing = SCHEMA.filter(
      (item) => !wide.has(item.key) && item.span === undefined,
    ).map((item) => item.key)

    expect(missing).toEqual([])
  })

  /** 验证数据组字段类型、最小项数与默认项结构。 */
  it('数据组是行钉在配置上的数组，出厂给一项、至少留一项', () => {
    const items = field(BAR_ITEMS_KEY)

    expect(items?.type).toBe('array')
    expect(items?.minItems).toBe(1)
    expect(items?.itemLabelKey).toBe('name')
    expect(Array.isArray(items?.default)).toBe(true)
  })

  /** 验证数据组项子字段集合与顺序。 */
  it('行内七个子字段逐字对上，顺序也钉住', () => {
    expect(itemFields().map((item) => item.key)).toEqual([
      'name',
      'unit',
      'precision',
      'color',
      'stack',
      'plot',
      'axis',
    ])
  })

  /** 验证堆叠分组字段文案与显示条件依赖取数来源。 */
  it('堆叠分组跟随整张图的取数来源，历史组留空沿用默认堆叠', () => {
    expect(itemField('stack')?.help).toContain('历史档')
    expect(itemField('stack')?.placeholder).not.toBe('留空不堆叠')
    expect(itemField('stack')?.help).toContain('默认组')
    expect(itemField('stack')?.when).toEqual({
      scope: 'root',
      key: 'valueSource',
      in: ['history'],
    })
  })

  /** 验证单位与精度字段被声明为内容键。 */
  it('数值口径虽然摆在样式分段，仍声明为内容', () => {
    expect(TOP_KEYS).toContain('unit')
    expect(TOP_KEYS).toContain('precision')
    expect(manifest.contentKeys).toContain('unit')
    expect(manifest.contentKeys).toContain('precision')
  })

  /** 验证顶层配置键名唯一无重复。 */
  it('顶层键不重复：重了的那一个在属性面板上会摆出两遍', () => {
    expect(new Set(TOP_KEYS).size).toBe(TOP_KEYS.length)
  })
})

/** 验证绑定槽及子槽属性声明。 */
describe('绑定槽', () => {
  /** 验证仅声明一个固定行数组槽并提供派生函数。 */
  it('唯一一个数组槽，行钉在配置上、行数由配置声明', () => {
    expect(manifest.bindings).toHaveLength(1)
    expect(slot()?.isArray).toBe(true)
    expect(slot()?.isEntityPinned).toBe(true)
    expect(typeof manifest.bindingRowCounts).toBe('function')
    expect(typeof manifest.bindingRowLabels).toBe('function')
  })

  /** 验证子槽键名与时序槽标记。 */
  it('两个子槽逐字对上，只有历史那一路声明 isTimeSeries', () => {
    const fields = slot()?.arrayFields ?? []

    expect(fields.map((item) => item.key)).toEqual([
      BAR_VALUE_FIELD,
      BAR_SERIES_FIELD,
    ])
    expect(fields[0]?.isTimeSeries).toBeUndefined()
    expect(fields[1]?.isTimeSeries).toBe(true)
  })

  /** 验证槽位与子槽均未标记为必填。 */
  it('一个子槽都不给 isRequired：给了会让整块被浮层盖住、逐行四档白画', () => {
    const specs = [slot(), ...(slot()?.arrayFields ?? [])]

    expect(specs.map((spec) => spec?.isRequired)).toEqual([
      undefined,
      undefined,
      undefined,
    ])
  })

  /** 验证行数量派生函数返回数组槽对应行数。 */
  it('数组槽在 arrayFields 里声明，绑点面板才认得出它是几行', () => {
    expect(manifest.bindingRowCounts?.({ [BAR_ITEMS_KEY]: [{}, {}] })).toEqual({
      [BAR_SLOT_KEY]: 2,
    })
  })
})

/** 验证自管状态展示与交互开关配置。 */
describe('状态与交互', () => {
  /** 验证模块自管逐行状态展示。 */
  it('自己画逐行状态，整格浮层因此不出', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
  })

  /** 验证模块开启图元交互上抛且关闭整块点击。 */
  it('只开图元上抛，不开整块可点：这一族摆得出缩放条', () => {
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBeUndefined()
    expect(TOP_KEYS).toContain('showDataZoom')
  })
})
