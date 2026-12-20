/** @fileoverview 行数账、列数账与单元格账三类结果块的布局、摘要结论、上限提示与样例展示验证。 */
import { DtNotice, DtTooltip } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import BarList from '@/pages/Modeling/Canvas/components/BarList.vue'
import CellsBlock from '@/pages/Modeling/Canvas/components/CellsBlock.vue'
import ColumnsBlock from '@/pages/Modeling/Canvas/components/ColumnsBlock.vue'
import RowsBlock from '@/pages/Modeling/Canvas/components/RowsBlock.vue'
import type { ReportBlock } from '@/pages/Modeling/Canvas/scripts/reportBlocks'

const LONG_NAME = '1#冷冻水泵出口温度与回水温度的差值折算后的读数' // 超长中文列名夹具

/**
 * 构造报告块数据结构。
 * @param kind 块类型标识
 * @param title 块标题
 * @param payload 块业务载荷
 */
function blockOf(
  kind: string,
  title: string,
  payload: Record<string, unknown>,
): ReportBlock {
  return {
    kind,
    zone: 'step',
    port: 'frame',
    title,
    tier: 0,
    isPrimary: null,
    payload,
  }
}

// 数据源取数漏斗报告块夹具
const SOURCE = blockOf('rows', '取数漏斗', {
  before: 5,
  after: 5,
  dropped: 0,
  dropped_blank: 0,
  ratio_configured: null,
  ratio_actual: null,
  funnel: [
    {
      name: '台账列数',
      value: null,
      unit: '列',
      note: '只取了其中几列，台账当前一共几列这里看不到',
    },
    { name: '选中', value: 3, unit: '列', note: '' },
    { name: '丢空列后', value: 2, unit: '列', note: '' },
    { name: '窗口命中', value: 5, unit: '行', note: '' },
    { name: '行数上限', value: 50000, unit: '行', note: '' },
    { name: '实取', value: 5, unit: '行', note: '' },
  ],
  funnel_total: 6,
  by_column: [],
})

// 缺失值丢弃报告块夹具
const HOLED = blockOf('rows', '丢缺失', {
  before: 5,
  after: 2,
  dropped: 3,
  dropped_blank: 1,
  ratio_configured: null,
  ratio_actual: 0.4,
  funnel: [
    { name: '进来', value: 5, unit: '行', note: '' },
    {
      name: '被判缺失',
      value: 3,
      unit: '行',
      note: '判据列里有一个空就丢这行',
    },
    { name: '留下', value: 2, unit: '行', note: '' },
  ],
  by_column: [
    { key: '湿度', count: 2, ratio: 0.666667 },
    { key: '露点', count: 2, ratio: 0.666667 },
  ],
})

// 数据集切分报告块夹具
const SPLIT = blockOf('rows', '切分的账', {
  before: 10,
  after: 10,
  dropped: 0,
  dropped_blank: 0,
  ratio_configured: 0.05,
  ratio_actual: 0.1,
  funnel: [
    { name: '切分前', value: 10, unit: '行', note: '' },
    { name: '训练集', value: 9, unit: '行', note: '' },
    { name: '测试集', value: 1, unit: '行', note: '' },
  ],
  by_column: [],
  notes: ['两路来自同一次取数，切分不改出处'],
})

// 滚动特征头部空行报告块夹具
const ROLLING = blockOf('rows', '空掉的行', {
  before: 5,
  after: 5,
  dropped: 0,
  dropped_blank: 0,
  ratio_configured: null,
  ratio_actual: null,
  funnel: [],
  by_column: [{ key: '露点@mean2', count: 1, ratio: 0.2, head: 1, empty: 0 }],
  notes: [
    { level: 'hint', text: '开头那几行是空值不是 0' },
    { level: 'alert', text: '窗口里的空值先被滤掉再折，所以分母逐行不同' },
  ],
})

// 独热编码列变更报告块夹具
const ONE_HOT = blockOf('columns', '列 diff', {
  added: ['机组=甲', '机组=丙', '机组=乙'],
  removed: ['机组'],
  kept: 3,
  dtype_before: [],
  reason: '1 列编成 3 个 0/1 列',
})

// 类型转换列对照报告块夹具
const CAST_COLUMNS = blockOf('columns', '类型对照', {
  added: [],
  removed: [],
  kept: 2,
  dtype_before: [{ key: '湿度', before: 'string', after: 'number' }],
  reason: '1 列转成数值，转不动的当成空值放过',
})

// 特征筛选报告块夹具
const SELECT = blockOf('columns', '保留与淘汰', {
  added: [],
  removed: ['湿度'],
  kept: 1,
  dtype_before: [],
  reason: '在 5 行训练行上按方差给 2 个候选列打分，留下前 1 列',
  degraded: true,
  degraded_reason: '图里下游的切分不是恰好一个，这一步于是在整帧上排名',
  notes: ['方差对量纲敏感，单位大的列方差天然大'],
})

// 类型转换失败单元格报告块夹具
const CAST_CELLS = blockOf('cells', '转不动的格', {
  by_column: [
    { key: '湿度', changed: 2, low: null, high: null, samples: ['--', 'n/a'] },
  ],
})

// 缺失值填充单元格报告块夹具
const FILL = blockOf('cells', '填了多少格', {
  by_column: [{ key: '露点', changed: 2, low: null, high: null, samples: [] }],
})

// 异常值截断单元格报告块夹具
const CLIP = blockOf('cells', '夹了多少格', {
  by_column: [
    { key: '露点', changed: 1, low: -10.25, high: 21.25, samples: [100.0] },
  ],
})

/** 验证行数账报告块的漏斗分轴、归因、比例对照与截断提示。 */
describe('行数的账', () => {
  /** 验证列级与行级漏斗分别占用独立坐标轴。 */
  it('列的三级与行的三级各占一条轴，量级差一万倍也读得出', () => {
    const wrapper = mount(RowsBlock, { props: { block: SOURCE } })
    const bars = wrapper.findAllComponents(BarList)

    expect(bars).toHaveLength(2)
    expect(bars[0]?.props('unit')).toBe('列')
    expect(bars[1]?.props('unit')).toBe('行')
    expect(wrapper.text()).toContain('按列数')
    expect(wrapper.text()).toContain('按行数')
  })

  /** 验证缺失数值的阶段展示破折号并在图下附带原因说明。 */
  it('拿不到的那一级印成「—」并把原因摆在图下', () => {
    const wrapper = mount(RowsBlock, { props: { block: SOURCE } })

    expect(wrapper.text()).toContain('—')
    expect(wrapper.text()).toContain(
      '台账列数：只取了其中几列，台账当前一共几列这里看不到',
    )
  })

  /** 验证图下摘要汇总前后行数、丢弃数、空值原因与首要归因列。 */
  it('图下那一行结论把四个数一起说清', () => {
    const wrapper = mount(RowsBlock, { props: { block: HOLED } })

    expect(wrapper.find('.dt-ml-rows__read').text()).toBe(
      '5 行 → 2 行，丢了 3 行（60%），其中 1 行是因为有空值（33.3%），' +
        '按列看最多的是「湿度」：2 行，占丢掉那些行的 66.7%',
    )
  })

  /** 验证按列归因条形图逐列展示行数与单位。 */
  it('归因那张图逐列印行数', () => {
    const wrapper = mount(RowsBlock, { props: { block: HOLED } })
    const blame = wrapper.findAllComponents(BarList).at(-1)

    expect(wrapper.text()).toContain('按列归因')
    expect(blame?.props('unit')).toBe('行')
    expect(blame?.text()).toContain('湿度')
    expect(blame?.text()).toContain('2 行')
  })

  /** 验证配置比例与实际达成比例同时展示并提示差异。 */
  it('配的比例与实际达成的比例两个都印，并说破它们不一样', () => {
    const wrapper = mount(RowsBlock, { props: { block: SPLIT } })
    const text = wrapper.find('.dt-ml-rows__ratios').text()

    expect(text).toContain('配的比例')
    expect(text).toContain('5%')
    expect(text).toContain('实际达成')
    expect(text).toContain('10%')
    expect(wrapper.find('.dt-ml-rows__apart').exists()).toBe(true)
  })

  /** 验证仅存在实际比例时缺失项展示破折号且不显示差异提示。 */
  it('只有实际达成时另一个印成「—」，那一行仍旧两个格子', () => {
    const wrapper = mount(RowsBlock, { props: { block: HOLED } })

    expect(wrapper.find('.dt-ml-rows__ratios').text()).toContain('—')
    expect(wrapper.find('.dt-ml-rows__apart').exists()).toBe(false)
  })

  /** 验证两项比例皆为空时隐藏比例对照行。 */
  it('两个比例都没有时整行不出现', () => {
    const wrapper = mount(RowsBlock, { props: { block: SOURCE } })

    expect(wrapper.find('.dt-ml-rows__ratios').exists()).toBe(false)
  })

  /** 验证无漏斗数据时以成对条形展示前后行数对比。 */
  it('没有漏斗时至少画出前后两根条', () => {
    const wrapper = mount(RowsBlock, { props: { block: ROLLING } })
    const bars = wrapper.findAllComponents(BarList)

    expect(bars[0]?.props('mode')).toBe('pairs')
    expect(bars[0]?.text()).toContain('5 → 5')
  })

  /** 验证阶段缺少单位时保持空单位并使用默认逐级标题。 */
  it('那一级没写单位时不编一个出来，只说这是逐级的账', () => {
    const wrapper = mount(RowsBlock, {
      props: {
        block: blockOf('rows', '逐级', {
          before: 8,
          after: 8,
          funnel: [{ name: '进来', value: 8 }],
        }),
      },
    })

    expect(wrapper.find('.dt-ml-rows__label').text()).toBe('逐级')
    expect(wrapper.findComponent(BarList).props('unit')).toBe('')
  })

  /** 验证告警与提示说明各自渲染在对应区域。 */
  it('告警整条摆出来，口径说明摆在图下', () => {
    const wrapper = mount(RowsBlock, { props: { block: ROLLING } })

    expect(wrapper.findComponent(DtNotice).text()).toContain(
      '窗口里的空值先被滤掉再折',
    )
    expect(wrapper.text()).toContain('开头那几行是空值不是 0')
  })

  /** 验证空载荷降级为零行变化展示而非白屏。 */
  it('payload 整个读不出来时退化成 0 行 → 0 行，不是白屏', () => {
    const wrapper = mount(RowsBlock, {
      props: { block: blockOf('rows', '行数账', {}) },
    })

    expect(wrapper.find('.dt-ml-rows__read').text()).toBe(
      '0 行 → 0 行，一行都没丢',
    )
    expect(wrapper.findAllComponents(BarList)).toHaveLength(1)
  })

  /** 验证漏斗阶段未发生截断时不输出截断提示。 */
  it('一级都没少时一个字都不说', () => {
    const wrapper = mount(RowsBlock, { props: { block: SOURCE } })

    expect(wrapper.text()).not.toContain('逐级账')
  })

  /** 验证漏斗总阶段数超出显示数量时输出截断提示与总数。 */
  it('真的截了才说，并说清一共几级', () => {
    const wrapper = mount(RowsBlock, {
      props: {
        block: blockOf('rows', '取数漏斗', {
          ...SOURCE.payload,
          funnel_total: 9,
        }),
      },
    })

    expect(wrapper.text()).toContain('共 9 个阶段，当前仅显示前 6 个阶段。')
  })

  /** 验证未携带漏斗总阶段数时不臆测展示截断提示。 */
  it('老运行没带这个数时不硬猜，一句都不说', () => {
    const wrapper = mount(RowsBlock, {
      props: {
        block: blockOf('rows', '取数漏斗', {
          ...SOURCE.payload,
          funnel_total: undefined,
        }),
      },
    })

    expect(wrapper.text()).not.toContain('逐级账')
  })

  /** 验证按列归因列表达到上限时显示截断提示。 */
  it('按列归因触到上限时说清摊得少的没带出来', () => {
    const many = Array.from({ length: 12 }, (_, seat) => ({
      key: `列${seat}`,
      count: 12 - seat,
      ratio: null,
    }))
    const wrapper = mount(RowsBlock, {
      props: {
        block: blockOf('rows', '丢缺失', {
          before: 20,
          after: 8,
          dropped: 12,
          by_column: many,
        }),
      },
    })

    expect(wrapper.text()).toContain('按列归因已经列到上限 12 列')
  })
})

/** 验证列数账报告块的新增移除名单、类型对照、折叠行为与上限提示。 */
describe('列的账', () => {
  /** 验证新增与移除列分组展示且包含真实列名。 */
  it('新增与移除两组名单各自成组，名单里是真的列名', () => {
    const wrapper = mount(ColumnsBlock, { props: { block: ONE_HOT } })
    const lists = wrapper.findAll('.dt-ml-cols__list')

    expect(lists).toHaveLength(2)
    expect(lists[0]?.text()).toContain('新增 3 列')
    expect(lists[0]?.text()).toContain('机组=甲')
    expect(lists[1]?.text()).toContain('移除 1 列')
  })

  /** 验证原样输出列变更原因说明。 */
  it('这一步为什么动列的那句话一个字不改地印出来', () => {
    const wrapper = mount(ColumnsBlock, { props: { block: SELECT } })

    expect(wrapper.find('.dt-ml-cols__reason').text()).toBe(
      '在 5 行训练行上按方差给 2 个候选列打分，留下前 1 列',
    )
  })

  /** 验证存在退化标记时完整展示退化提示信息。 */
  it('静默退化的那一句整条摆出来', () => {
    const wrapper = mount(ColumnsBlock, { props: { block: SELECT } })

    expect(wrapper.findComponent(DtNotice).text()).toContain(
      '图里下游的切分不是恰好一个',
    )
  })

  /** 验证未退化时不展示退化提示文本。 */
  it('没退化时那句话一个字都不出现', () => {
    const wrapper = mount(ColumnsBlock, {
      props: {
        block: blockOf('columns', '保留与淘汰', {
          kept: 1,
          degraded: false,
          degraded_reason: '这句不该印',
        }),
      },
    })

    expect(wrapper.text()).not.toContain('这句不该印')
  })

  /** 验证类型对照区域逐列显示变更前后的数据类型。 */
  it('类型对照逐列印出前后两个类型', () => {
    const wrapper = mount(ColumnsBlock, { props: { block: CAST_COLUMNS } })

    expect(wrapper.find('.dt-ml-cols__types').text()).toContain('湿度')
    expect(wrapper.find('.dt-ml-cols__cast').text()).toBe('string → number')
    expect(wrapper.find('.dt-ml-cols__read').text()).toBe(
      '这一步之后一共 2 列：1 列换了类型',
    )
  })

  /** 验证短名单默认展开而长名单默认折叠。 */
  it('名单短的摊开、长的折起来', () => {
    const many = Array.from({ length: 60 }, (_, seat) => `列${seat}`)
    const wrapper = mount(ColumnsBlock, {
      props: { block: blockOf('columns', '新增列', { added: many, kept: 62 }) },
    })

    expect(wrapper.find('.dt-ml-cols__list').attributes('open')).toBeUndefined()
    expect(
      mount(ColumnsBlock, { props: { block: ONE_HOT } })
        .find('.dt-ml-cols__list')
        .attributes('open'),
    ).toBeDefined()
  })

  /** 验证列名单达到 60 列上限时提示未展示全部。 */
  it('名单触到上限时说清后面的列名没带出来', () => {
    const many = Array.from({ length: 60 }, (_, seat) => `列${seat}`)
    const wrapper = mount(ColumnsBlock, {
      props: { block: blockOf('columns', '新增列', { added: many, kept: 62 }) },
    })

    expect(wrapper.text()).toContain('名单已到上限 60 列，原始总数未记录')
  })

  /** 验证类型对照达到 12 列上限时提示未展示全部。 */
  it('类型对照触到上限时也说清', () => {
    const many = Array.from({ length: 12 }, (_, seat) => ({
      key: `列${seat}`,
      before: 'string',
      after: 'number',
    }))
    const wrapper = mount(ColumnsBlock, {
      props: {
        block: blockOf('columns', '类型对照', { dtype_before: many, kept: 12 }),
      },
    })

    expect(wrapper.text()).toContain('名单已到上限 12 列，原始总数未记录')
  })

  /** 验证超长中文列名通过悬停提示提供完整文本。 */
  it('长中文列名截断靠版式，全名挂在 DtTooltip 上', () => {
    const wrapper = mount(ColumnsBlock, {
      props: {
        block: blockOf('columns', '新增列', { added: [LONG_NAME], kept: 2 }),
      },
    })

    expect(wrapper.findComponent(DtTooltip).props('content')).toBe(LONG_NAME)
    expect(wrapper.find('.dt-ml-cols__text').text()).toBe(LONG_NAME)
  })

  /** 验证无任何列变更时不渲染空名单并输出说明文案。 */
  it('一列都没动时照实说，不摆两组空名单', () => {
    const wrapper = mount(ColumnsBlock, {
      props: { block: blockOf('columns', '列 diff', {}) },
    })

    expect(wrapper.findAll('.dt-ml-cols__list')).toHaveLength(0)
    expect(wrapper.find('.dt-ml-cols__read').text()).toBe(
      '这一步之后一共 0 列：这一步一列都没动',
    )
  })
})

/** 验证单元格账报告块的变更统计、区间、原始样例、空态与上限提示。 */
describe('格子的账', () => {
  /** 验证逐列渲染变更格数、数值区间与原值样例。 */
  it('逐列印格数、区间与原值样例', () => {
    const wrapper = mount(CellsBlock, { props: { block: CLIP } })

    expect(wrapper.find('.dt-ml-cells__num').text()).toBe('1 格')
    expect(wrapper.find('.dt-ml-cells__range').text()).toBe('-10.25 ~ 21.25')
    expect(wrapper.find('.dt-ml-cells__samples').text()).toContain('100')
  })

  /** 验证原值占位符字符串按原文展示。 */
  it('原值里的占位符一个字不改地印出来', () => {
    const wrapper = mount(CellsBlock, { props: { block: CAST_CELLS } })
    const samples = wrapper.find('.dt-ml-cells__samples').text()

    expect(samples).toContain('--')
    expect(samples).toContain('n/a')
  })

  /** 验证非数值列展示无取值区间说明。 */
  it('不是数值的列不印区间，改说清为什么没有', () => {
    const wrapper = mount(CellsBlock, { props: { block: CAST_CELLS } })

    expect(wrapper.find('.dt-ml-cells__range').text()).toBe(
      '非数值列无取值区间',
    )
  })

  /** 验证缺少原值样例时展示未返回提示文案。 */
  it('没带回原值样例时明说，不留一行空白', () => {
    const wrapper = mount(CellsBlock, { props: { block: FILL } })

    expect(wrapper.find('.dt-ml-cells__samples').text()).toBe(
      '未返回该列的原始值样例',
    )
  })

  /** 验证空值样例明确展示为空占位标签。 */
  it('原本就是空的那一格印成「（空）」，不是凭空少一个样例', () => {
    const wrapper = mount(CellsBlock, {
      props: {
        block: blockOf('cells', '转不动的格', {
          by_column: [{ key: '湿度', changed: 1, samples: [null] }],
        }),
      },
    })

    expect(wrapper.find('.dt-ml-cells__samples').text()).toContain('（空）')
  })

  /** 验证图下结论汇总修改格总数并注明行数未变。 */
  it('图下那一行结论说清行数一行没变', () => {
    const wrapper = mount(CellsBlock, { props: { block: CAST_CELLS } })

    expect(wrapper.find('.dt-ml-cells__read').text()).toBe(
      '1 列上一共改了 2 个格子，行数一行都没变；最多的是「湿度」：2 格',
    )
  })

  /** 验证无单元格变更时展示空态提示文本。 */
  it('一个格子都没改时给一句空态，不是一片空白', () => {
    const wrapper = mount(CellsBlock, {
      props: { block: blockOf('cells', '转不动的格', { by_column: [] }) },
    })

    expect(wrapper.findComponent(BarList).props('emptyText')).toBe(
      '当前步骤未修改任何单元格',
    )
    expect(wrapper.find('.dt-ml-cells__read').text()).toBe(
      '一个格子都没有被改，行数也没变',
    )
  })

  /** 验证样例数达到上限时展示截断提示。 */
  it('样例触到上限时说清只带了前几个', () => {
    const wrapper = mount(CellsBlock, {
      props: {
        block: blockOf('cells', '转不动的格', {
          by_column: [{ key: '湿度', changed: 9, samples: ['--', 'n/a', '?'] }],
        }),
      },
    })

    expect(wrapper.text()).toContain('样例已经列到上限 3 个')
  })

  /** 验证逐列记录达到上限时展示截断提示。 */
  it('逐列的账触到上限时说清改得少的没带出来', () => {
    const many = Array.from({ length: 12 }, (_, seat) => ({
      key: `列${seat}`,
      changed: 12 - seat,
      samples: [],
    }))
    const wrapper = mount(CellsBlock, {
      props: { block: blockOf('cells', '换了多少个数', { by_column: many }) },
    })

    expect(wrapper.text()).toContain('逐列的账已经列到上限 12 列')
  })

  /** 验证超长列名与超长原值均通过悬停提示提供完整内容。 */
  it('超长的原值截断靠版式，全值挂在 DtTooltip 上', () => {
    const long = '这是一段很长的原值备注文字写在台账里没人管过'
    const wrapper = mount(CellsBlock, {
      props: {
        block: blockOf('cells', '转不动的格', {
          by_column: [{ key: LONG_NAME, changed: 1, samples: [long] }],
        }),
      },
    })
    const head = wrapper.find('.dt-ml-cells__head').findComponent(DtTooltip)
    const sample = wrapper
      .find('.dt-ml-cells__samples')
      .findComponent(DtTooltip)

    expect(head.props('content')).toBe(LONG_NAME)
    expect(sample.props('content')).toBe(long)
    expect(sample.text()).toBe(long)
  })

  /** 验证重复列名记录均被完整保留渲染。 */
  it('同一列被讲两遍时两行都在，不会撞 key 少掉一行', () => {
    const wrapper = mount(CellsBlock, {
      props: {
        block: blockOf('cells', '换了多少个数', {
          by_column: [
            { key: '露点', changed: 2, samples: [] },
            { key: '露点', changed: 1, samples: [] },
          ],
        }),
      },
    })

    expect(wrapper.findAll('.dt-ml-cells__rows > li')).toHaveLength(2)
  })
})
