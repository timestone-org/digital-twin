/** @fileoverview 验证趋势图数值列筛选、系列选择、折线转换、脏态判定与截断提示行为。 */
import { describe, expect, it } from 'vitest'

import type { DatasetColumn } from '@dt/contracts'

import {
  MAX_TREND_SERIES,
  columnTrendItems,
  countTrendPoints,
  datasetChartSeries,
  isSelectionDirty,
  numericTrendColumns,
  pointChartSeries,
  seedTrendSelection,
  toggleTrendKey,
  truncationHint,
  type TrendItem,
} from '@/features/trend/trendSeries'

/**
 * 构造台账列测试夹具。
 * @param over 需要覆盖的列字段。
 */
function column(over: Partial<DatasetColumn> = {}): DatasetColumn {
  return {
    id: 'c1',
    table_id: 't1',
    key: 'power',
    name: '有功功率',
    unit: 'kW',
    decimals: 2,
    data_type: 'number',
    source: 'point',
    agg: 'avg',
    node_key: 's1:p1',
    formula: null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造趋势图可选项测试夹具。
 * @param key 趋势项标识。
 * @param unit 计量单位。
 */
function item(key: string, unit = 'kW'): TrendItem {
  return { key, label: key, unit, isDrawable: true, holdMs: 0 }
}

/** 验证趋势图数值列筛选与标签格式化。 */
describe('哪些列画得出', () => {
  /** 验证仅数值类型列进入可绘制清单。 */
  it('只有数值列进清单：文本与真假列画不成曲线', () => {
    const columns = [
      column({ key: 'a', data_type: 'number' }),
      column({ key: 'b', data_type: 'string' }),
      column({ key: 'c', data_type: 'bool' }),
    ]
    expect(numericTrendColumns(columns).map((one) => one.key)).toEqual(['a'])
  })

  /** 验证带单位的列在标签中附带量纲并用于坐标轴分组。 */
  it('量纲进标签，也当 Y 轴分组键——同量纲共用一条轴', () => {
    const [first] = columnTrendItems([column({ unit: 'kW' })])
    expect(first?.label).toBe('有功功率（kW）')
    expect(first?.unit).toBe('kW')
  })

  /** 验证无单位的列直接展示名称且不附空括号。 */
  it('没有量纲的列不硬编一个括号出来', () => {
    const [first] = columnTrendItems([column({ unit: null })])
    expect(first?.label).toBe('有功功率')
  })
})

/** 验证趋势项初始预选、切换与数量上限控制。 */
describe('勾选', () => {
  /** 验证初始化时自动预选前若干条趋势项。 */
  it('进来先勾上前几条，免得面板是一张空图', () => {
    const items = ['a', 'b', 'c', 'd'].map((key) => item(key))
    expect(seedTrendSelection(items)).toEqual(['a', 'b', 'c'])
  })

  /** 验证再次切换已选中项会将其取消。 */
  it('再勾一条就取消：同一个入口既加又减', () => {
    expect(toggleTrendKey(['a', 'b'], 'a')).toEqual(['b'])
  })

  /** 验证选中数量达到上限时不再追加新项。 */
  it('到上限就不再加——再多既分不清颜色也读不出交叉', () => {
    const full = Array.from({ length: MAX_TREND_SERIES }, (_, at) => `k${at}`)
    expect(toggleTrendKey(full, 'extra')).toEqual(full)
  })
})

/** 验证台账与点位数据转换为图表折线系列的行为。 */
describe('摊成折线系列', () => {
  const items = [item('a'), item('b')]

  /** 验证未查询过的选中列不进入折线系列。 */
  it('⚠ 勾了但这一次没取过数的列不进图，绝不画成一条空曲线', () => {
    const series = datasetChartSeries(
      { a: [{ ts: '2026-08-24T00:00:00.000Z', value: 1 }] },
      items,
      ['a', 'b'],
    )
    expect(series.map((one) => one.key)).toEqual(['a'])
  })

  /** 验证已查询但无数据点的列保留为空系列。 */
  it('取过数但确实没有点的列画得出来——那是「这段时间没有数据」', () => {
    const series = datasetChartSeries({ a: [] }, items, ['a'])
    expect(series).toHaveLength(1)
    expect(series[0]?.points).toEqual([])
  })

  /** 验证字符串形式的数值可正常转换为曲线点。 */
  it('精确小数按 string 回来时照样画得出', () => {
    const series = datasetChartSeries(
      { a: [{ ts: '2026-08-24T00:00:00.000Z', value: '1.25' }] },
      items,
      ['a'],
    )
    expect(series[0]?.points).toEqual([['2026-08-24T00:00:00.000Z', 1.25]])
  })

  /** 验证非数值内容转换为空值断档点。 */
  it('认不出来的取值画成断档（null）而不是被跳过', () => {
    const series = datasetChartSeries(
      { a: [{ ts: '2026-08-24T00:00:00.000Z', value: '停机' }] },
      items,
      ['a'],
    )
    expect(series[0]?.points).toEqual([['2026-08-24T00:00:00.000Z', null]])
  })

  /** 验证点位毫秒时间戳转换为 UTC RFC3339 字符串。 */
  it('点位历史的毫秒时刻换成 RFC3339 再交给图', () => {
    const series = pointChartSeries(
      { a: [{ t: Date.parse('2026-08-24T00:00:00.000Z'), v: 3 }] },
      items,
      ['a'],
    )
    expect(series[0]?.points).toEqual([['2026-08-24T00:00:00.000Z', 3]])
  })

  /** 验证统计多个折线系列的累计数据点数。 */
  it('数得出图上一共多少个点', () => {
    expect(
      countTrendPoints([
        { key: 'a', name: 'a', unit: '', axis: '', points: [['x', 1]] },
        { key: 'b', name: 'b', unit: '', axis: '', points: [] },
      ]),
    ).toBe(1)
  })
})

/** 验证趋势项勾选变更后的脏态判定。 */
describe('勾选变脏', () => {
  /** 验证尚未查询过时脏态为假。 */
  it('还没查过时不算脏——那时图上本来就什么都没有', () => {
    expect(isSelectionDirty(false, ['a'], {})).toBe(false)
  })

  /** 验证勾选包含未查询过的列时判定为脏态。 */
  it('勾了一条这次没取过的列就算脏，得提示重查', () => {
    expect(isSelectionDirty(true, ['a', 'b'], { a: [] })).toBe(true)
  })

  /** 验证全部勾选列均已存在于结果中时不算脏态。 */
  it('勾选全在上一次结果里时不算脏', () => {
    expect(isSelectionDirty(true, ['a'], { a: [], b: [] })).toBe(false)
  })

  /** 验证与原型键名冲突的列标识仍能安全转换与判脏。 */
  it('列标识命中 Object.prototype 键名时不崩溃且正确判定脏态', () => {
    const items: TrendItem[] = [
      {
        key: 'constructor',
        label: '构造列',
        unit: '',
        isDrawable: true,
        holdMs: 0,
      },
      {
        key: 'toString',
        label: '字符列',
        unit: '',
        isDrawable: true,
        holdMs: 0,
      },
    ]
    expect(datasetChartSeries({}, items, ['constructor', 'toString'])).toEqual(
      [],
    )
    expect(pointChartSeries({}, items, ['constructor', 'toString'])).toEqual([])
    expect(isSelectionDirty(true, ['constructor'], {})).toBe(true)
    expect(isSelectionDirty(true, ['toString'], { toString: [] })).toBe(false)
  })
})

/** 验证不同截断方向的提示文案。 */
describe('截断提示', () => {
  /** 验证较早数据截断提示包含条数与方向说明。 */
  it('⚠ 台账序列砍掉的是更早那一段，必须说出来', () => {
    const text = truncationHint('earlier', 5000)
    expect(text).toContain('5000')
    expect(text).toContain('更早')
    expect(text).toContain('缩小')
  })

  /** 验证较晚数据截断提示准确标识截断方向。 */
  it('⚠ 点位历史砍掉的是更晚那一段，两句话不许混用', () => {
    expect(truncationHint('later', 2000)).toContain('更晚')
  })
})
