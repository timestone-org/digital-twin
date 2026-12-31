/**
 * @fileoverview 列视图映射与排序逻辑的测试套件，验证来源徽标、聚合口径、数据类型、来源详情与顺序排列行为。
 */
import { describe, expect, it } from 'vitest'
import type { DatasetColumn } from '@dt/contracts'
import { DATASET_AGG_FUNCS } from '@dt/contracts'

import {
  AGG_OPTIONS,
  aggMeta,
  aggOptionsFor,
  compactNodeKey,
  sortByOrder,
  sourceDetail,
  sourceMeta,
  SOURCE_OPTIONS,
  typeLabel,
  TYPE_OPTIONS,
} from '@/pages/Dataset/TableDetail/scripts/columnView'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试默认时间戳

/**
 * 构造台账列测试对象。
 * @param over 需要覆盖的列字段
 */
function column(over: Partial<DatasetColumn> = {}): DatasetColumn {
  return {
    id: 'c1',
    table_id: 't1',
    key: 'inflow',
    name: '进水量',
    unit: 'm³',
    decimals: 2,
    data_type: 'number',
    source: 'manual',
    agg: 'avg',
    node_key: null,
    formula: null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/** 验证列来源徽标文案与下拉选项映射规则。 */
describe('来源徽标', () => {
  /** 验证已知三种列来源返回对应中文名称。 */
  it('三档来源各有自己的说法', () => {
    expect(sourceMeta('manual').label).toBe('人工录入')
    expect(sourceMeta('point').label).toBe('点位汇总')
    expect(sourceMeta('formula').label).toBe('公式计算')
  })

  /** 验证未知来源保留原始标识并附带提示说明。 */
  it('⚠ 认不出的来源原样显示：显示成空白会被读成「这一列没配来源」', () => {
    const unknown = sourceMeta('modbus')
    expect(unknown.label).toBe('modbus')
    expect(unknown.hint).toContain('暂不支持')
  })

  /** 验证来源下拉选项与契约常量一致。 */
  it('下拉选项由 contracts 的常量铺开，不是页面里另抄一份', () => {
    expect(SOURCE_OPTIONS.map((one) => one.value)).toEqual([
      'manual',
      'point',
      'formula',
    ])
  })
})

/** 验证聚合口径说明文案与下拉选项构建规则。 */
describe('聚合口径', () => {
  /** 验证所有已知聚合口径都提供可读说明。 */
  it('八档口径每一档都有一句能解释「这个数怎么算出来」的说明', () => {
    for (const agg of DATASET_AGG_FUNCS) {
      expect(aggMeta(agg).desc.length, agg).toBeGreaterThan(8)
    }
  })

  /** 验证未知聚合口径保留原始代码与通用说明。 */
  it('⚠ 认不出的口径退化成原始代码 + 通用说明，绝不隐藏这个选项', () => {
    const unknown = aggMeta('p95')
    expect(unknown.label).toBe('p95')
    expect(unknown.desc).toContain('后端新增')
  })

  /** 验证增量口径说明体现跨周期计算含义。 */
  it('增量说清了它是跨桶的，不是桶内首末之差', () => {
    expect(aggMeta('delta').desc).toContain('上一周期末值')
  })

  /** 验证编辑未知聚合口径时将其保留在下拉选项末尾。 */
  it('⚠ 编辑一列时，界面不认识的那一档也留在下拉里：不留就会被随手改掉', () => {
    const options = aggOptionsFor('p95')
    expect(options).toHaveLength(AGG_OPTIONS.length + 1)
    expect(options[options.length - 1]?.value).toBe('p95')
  })

  /** 验证已知聚合口径不会生成重复下拉项。 */
  it('认得出的口径不多铺一条重复选项', () => {
    expect(aggOptionsFor('avg')).toHaveLength(AGG_OPTIONS.length)
  })

  /** 验证聚合口径选项标签包含原始口径代码。 */
  it('下拉标签带上原始代码：文档、报错与导出表头里露出来的都是它', () => {
    expect(AGG_OPTIONS.map((one) => one.value)).toEqual([...DATASET_AGG_FUNCS])
    expect(AGG_OPTIONS[0]?.label).toContain('avg')
  })
})

/** 验证数据类型下拉选项与标签兜底规则。 */
describe('数据类型', () => {
  /** 验证三种已知数据类型映射为对应中文标签。 */
  it('三档类型各有中文说法', () => {
    expect(TYPE_OPTIONS.map((one) => one.label)).toEqual([
      '数值',
      '文本',
      '布尔',
    ])
  })

  /** 验证未知数据类型原样返回标识字符串。 */
  it('认不出的类型同样原样显示', () => {
    expect(typeLabel('json')).toBe('json')
  })
})

/** 验证不同列来源下的来源详情展示与点位缩写规则。 */
describe('来源详情那一格', () => {
  /** 验证点位列详情按聚合口径在前、点位标识在后的顺序展示。 */
  it('⚠ 点位列先摆聚合口径再摆点位：这一格的数是均值还是增量是头号疑问', () => {
    const detail = sourceDetail(
      column({ source: 'point', agg: 'delta', node_key: 'src1:meter.kwh' }),
    )
    expect(detail.aggLabel).toBe('增量')
    expect(detail.text).toBe('src1:meter.kwh')
    expect(detail.title.indexOf('增量')).toBeLessThan(
      detail.title.indexOf('src1:meter.kwh'),
    )
  })

  /** 验证未绑定点位时展示未绑定提示文案。 */
  it('点位列还没绑点位时如实说，不显示成一个空格子', () => {
    const detail = sourceDetail(column({ source: 'point', node_key: null }))
    expect(detail.text).toBe('尚未绑定点位')
  })

  /** 验证公式列展示表达式原文或未配置提示。 */
  it('公式列摆公式原文，没写时也如实说', () => {
    expect(
      sourceDetail(column({ source: 'formula', formula: '{a}-{b}' })).text,
    ).toBe('{a}-{b}')
    expect(
      sourceDetail(column({ source: 'formula', formula: null })).text,
    ).toBe('尚未配置公式')
  })

  /** 验证人工录入列不展示聚合口径徽标。 */
  it('人工录入列不摆口径徽标——它压根没有聚合这回事', () => {
    expect(sourceDetail(column()).aggLabel).toBeNull()
    expect(sourceDetail(column()).text).toBe('人工填写')
  })

  /** 验证带 UUID 前缀的点位标识在展示层截短并在提示中保留全称。 */
  it('点位标识带 36 位数据源 UUID 前缀时展示层只露编码，悬停 title 保留完整标识', () => {
    const fullKey = '019d8b3e-9a4a-72ab-88c1-1234567890ab:meter.kwh'
    expect(compactNodeKey(fullKey)).toBe('meter.kwh')
    expect(compactNodeKey('src1:meter.kwh')).toBe('src1:meter.kwh')
    const detail = sourceDetail(
      column({ source: 'point', agg: 'avg', node_key: fullKey }),
    )
    expect(detail.text).toBe('meter.kwh')
    expect(detail.title).toContain(fullKey)
  })
})

/** 验证台账列按顺序字段排序且不修改原数组。 */
describe('列顺序', () => {
  /** 验证排序结果严格按照 order_index 升序排列。 */
  it('按 order_index 排，不信任后端的返回次序', () => {
    const sorted = sortByOrder([
      column({ id: 'c2', order_index: 2 }),
      column({ id: 'c0', order_index: 0 }),
      column({ id: 'c1', order_index: 1 }),
    ])
    expect(sorted.map((one) => one.id)).toEqual(['c0', 'c1', 'c2'])
  })

  /** 验证排序操作返回新数组而不改动输入数组。 */
  it('不就地改传进来的那份数组', () => {
    const given = [
      column({ id: 'c2', order_index: 2 }),
      column({ id: 'c0', order_index: 0 }),
    ]
    sortByOrder(given)
    expect(given.map((one) => one.id)).toEqual(['c2', 'c0'])
  })
})
