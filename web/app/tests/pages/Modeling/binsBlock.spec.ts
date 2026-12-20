/**
 * @fileoverview 分箱报告块的展示契约测试，覆盖分布直方图、丢弃段与正态参考曲线、
 * 多列折叠截断、比率横条以及各类退化分支。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import BinsBlock from '@/pages/Modeling/Canvas/components/BinsBlock.vue'
import type { ReportBlock } from '@/pages/Modeling/Canvas/scripts/reportBlocks'

/**
 * 构造分箱类型报告块。
 * @param payload 报告块载荷
 * @param title 报告块标题
 */
function blockOf(
  payload: Record<string, unknown>,
  title = '空的格最多的几列',
): ReportBlock {
  return {
    kind: 'bins',
    zone: 'charts',
    port: 'frame',
    title,
    tier: 1,
    isPrimary: null,
    payload,
  }
}

// 关联时刻差与右行复用次数样例
const JOIN = blockOf(
  {
    by_column: [
      {
        key: '时刻差（毫秒）',
        bins: [3.0, ...Array.from({ length: 29 }, () => 0)],
        low: 0.0,
        high: 3000.0,
        marks: [
          { at: 3000.0, label: '容差', intent: 'danger' },
          { at: 0.0, label: '中位差', intent: 'info' },
        ],
        off_axis: null,
      },
      {
        key: '右行被命中次数',
        bins: [3.0],
        low: 1.0,
        high: 1.0,
        marks: [{ at: 1.0, label: '最多被命中', intent: 'info' }],
        off_axis: { label: '从没被用上', count: 1 },
      },
    ],
  },
  '时刻差与右行复用次数',
)

// 数据质量两段比率样例
const QUALITY = blockOf({
  by_column: [
    {
      key: '散射辐照度',
      bins: [0.375, 0.0],
      labels: ['空的格', '转坏的格'],
      low: 0.0,
      high: 1.0,
      marks: [],
      off_axis: null,
    },
    {
      key: '风向',
      bins: [0.125, 0.125],
      labels: ['空的格', '转坏的格'],
      low: 0.0,
      high: 1.0,
      marks: [],
      off_axis: null,
    },
  ],
})

// 触及分箱上限的频数分布样例
const FILTER_BINS = [
  1,
  ...Array.from({ length: 19 }, () => 0),
  1,
  ...Array.from({ length: 18 }, () => 0),
  1,
]

// 筛行步骤判据列分布样例
const FILTER = blockOf(
  {
    by_column: [
      {
        key: '露点',
        bins: FILTER_BINS,
        low: 1.0,
        high: 9.0,
        marks: [{ at: 5.0, label: '阈值', intent: 'danger' }],
        off_axis: { label: '空值（不在这条轴上）', count: 2 },
      },
    ],
  },
  '判据列的分布',
)

// 空值率阈值参考线定义
const RATIO_MARK = { at: 0.5, label: '阈值', intent: 'danger' }

// 单列空值率比率样例
const RATIO = blockOf(
  {
    by_column: [
      {
        key: '露点',
        bins: [0.75],
        low: 0,
        high: 1,
        marks: [RATIO_MARK],
        off_axis: null,
      },
      {
        key: '湿度',
        bins: [0.25],
        low: 0,
        high: 1,
        marks: [RATIO_MARK],
        off_axis: null,
      },
    ],
  },
  '各列空值率',
)

// 类型转换前后空值率对比样例
const PAIRED = blockOf(
  {
    by_column: [
      {
        key: '湿度',
        bins: [0.25, 0.5],
        low: 0.0,
        high: 1.0,
        marks: [],
        off_axis: null,
      },
    ],
  },
  '空值率前后',
)

/** 分箱报告块直方图分布模式测试组。 */
describe('分布档', () => {
  /** 验证每列独立绘制直方图且零频次分箱不绘制柱体。 */
  it('一列一张直方图，柱按两端等宽铺开', () => {
    const wrapper = mount(BinsBlock, { props: { block: JOIN } })

    expect(wrapper.findAll('.dt-ml-bins__cell')).toHaveLength(2)
    expect(wrapper.findAll('.dt-ml-hist__bar-kept')).toHaveLength(2)
    expect(wrapper.find('.dt-ml-hist__bar-kept title').text()).toBe(
      '0 ~ 100：3 行',
    )
  })

  /** 验证报告块标题按传入值展示。 */
  it('块的标题照实印出来', () => {
    const wrapper = mount(BinsBlock, { props: { block: QUALITY } })

    expect(wrapper.find('.dt-ml-bins__title').text()).toBe('空的格最多的几列')
  })

  /** 验证图下说明包含横轴范围、箱数与参考线信息。 */
  it('图下那行结论说清轴铺在哪、几个箱、参考线在哪', () => {
    const wrapper = mount(BinsBlock, { props: { block: JOIN } })

    expect(wrapper.findAll('.dt-ml-bins__note')[0]?.text()).toBe(
      '横轴 0 ~ 3000，共 30 个箱；参考线 2 条：容差（3000）、中位差（0）',
    )
  })

  /** 验证空值等离轴样本渲染为独立离轴柱并在摘要中说明。 */
  it('离轴柱照画：因空值落不到轴上的行不许混进桶里', () => {
    const wrapper = mount(BinsBlock, { props: { block: FILTER } })

    expect(wrapper.find('.dt-ml-hist__bar-off').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-hist__summary').text()).toContain(
      '空值（不在这条轴上）：2 行',
    )
  })

  /** 验证分箱数量达到上限时给出提示文案。 */
  it('箱数触到上限时说清更细的分不出来', () => {
    const wrapper = mount(BinsBlock, { props: { block: FILTER } })

    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '横轴 1 ~ 9，共 40 个箱；参考线 1 条：阈值（5），已达到分箱数量上限（40）',
    )
  })

  /** 验证参考线按语义级别着色，未知级别回退为提示档。 */
  it('参考线的语义色跟着 intent 走，认不出的落到最轻那一档', () => {
    const unknown = blockOf({
      by_column: [
        {
          key: '露点',
          bins: [1, 2],
          low: 0,
          high: 4,
          marks: [
            { at: 1, label: '下界', intent: 'danger' },
            { at: 3, label: '说不清', intent: '天外来客' },
          ],
          off_axis: null,
        },
      ],
    })
    const wrapper = mount(BinsBlock, { props: { block: unknown } })

    expect(wrapper.find('.dt-ml-hist__mark--danger').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-hist__mark--info').exists()).toBe(true)
  })
})

/** 分箱图丢弃段斜纹与正态参考曲线测试组。 */
describe('丢弃段与正态参考曲线', () => {
  const CUT = blockOf(
    {
      by_column: [
        {
          key: '露点',
          bins: [1.0, 1.0, 1.0],
          dropped: [1.0, 0.0, 0.0],
          low: 1.0,
          high: 9.0,
          marks: [{ at: 5.0, label: '阈值', intent: 'danger' }],
          off_axis: { label: '空值（不在这条轴上）', count: 2 },
        },
      ],
    },
    '判据列的分布',
  )

  const RESIDUAL = blockOf(
    {
      by_column: [
        {
          key: 'residual',
          bins: [1.0, 2.0, 1.0],
          dropped: [],
          low: -3.0,
          high: 3.0,
          marks: [{ at: 0, label: '零误差', intent: 'warning' }],
          off_axis: null,
          curve: { mean: 0.5, sd: 1.5 },
        },
      ],
    },
    '残差分布',
  )

  /** 验证被筛除分箱渲染为丢弃段并保留未被筛除分箱。 */
  it('被筛掉的那一段画成斜纹，留下的那几桶一根斜纹都没有', () => {
    const wrapper = mount(BinsBlock, { props: { block: CUT } })
    const dropped = wrapper.findAll('.dt-ml-hist__bar-dropped')

    expect(dropped).toHaveLength(1)
    expect(dropped[0]?.find('title').text()).toBe(
      '1 ~ 3.6667：1 行，其中 1 行已由当前步骤筛除',
    )
    expect(wrapper.findAll('.dt-ml-hist__bar-kept')).toHaveLength(2)
  })

  /** 验证摘要同时显示被筛除行数与占比。 */
  it('图下那行结论把丢弃的行数与占比一起说出来', () => {
    const wrapper = mount(BinsBlock, { props: { block: CUT } })

    expect(wrapper.find('.dt-ml-hist__summary').text()).toContain(
      '已由当前步骤筛除 1 行（33.3%）',
    )
  })

  /** 验证无丢弃数据时不渲染丢弃段和对应图例。 */
  it('一行都没丢的那一块不画斜纹也不摆图例', () => {
    const wrapper = mount(BinsBlock, { props: { block: JOIN } })

    expect(wrapper.find('.dt-ml-hist__bar-dropped').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-hist__legend').exists()).toBe(false)
  })

  /** 验证提供分布参数时绘制正态参考曲线。 */
  it('带了参数的那一列画出正态参考曲线', () => {
    const wrapper = mount(BinsBlock, { props: { block: RESIDUAL } })
    const curve = wrapper.find('.dt-ml-hist__curve')

    expect(curve.exists()).toBe(true)
    expect(curve.attributes('points')?.split(' ').length).toBe(49)
  })

  /** 验证未提供分布参数时不绘制参考曲线。 */
  it('没带参数的那一列一条曲线都不画', () => {
    const wrapper = mount(BinsBlock, { props: { block: JOIN } })

    expect(wrapper.find('.dt-ml-hist__curve').exists()).toBe(false)
  })
})

/** 分布档缺失或异常数据退化分支测试组。 */
describe('分布档的退化分支', () => {
  /** 验证空载荷时显示空态说明且不渲染图表。 */
  it('payload 整个是空的：照实说没有分布，不画一张空框', () => {
    const wrapper = mount(BinsBlock, { props: { block: blockOf({}) } })

    expect(wrapper.find('.dt-ml-bins__summary').text()).toBe(
      '当前步骤暂无分布数据。',
    )
    expect(wrapper.find('svg').exists()).toBe(false)
  })

  /** 验证空列集合不渲染任何分箱单元。 */
  it('一列都没有时也不画格子', () => {
    const wrapper = mount(BinsBlock, {
      props: { block: blockOf({ by_column: [] }) },
    })

    expect(wrapper.findAll('.dt-ml-bins__cell')).toHaveLength(0)
  })

  /** 验证缺少数值范围时展示缺范围说明并占位。 */
  it('两端读不出来时照实说画不出，不拿下标当刻度', () => {
    const noRange = blockOf({
      by_column: [
        { key: '湿度', bins: [3, 4], low: null, high: null, marks: [] },
      ],
    })
    const wrapper = mount(BinsBlock, { props: { block: noRange } })

    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '已返回 2 个区间的频数，但缺少数值范围，无法绘制分布图。',
    )
    expect(wrapper.find('.dt-ml-hist__blank').exists()).toBe(true)
  })

  /** 验证范围和频数均缺失时展示无分布数据提示。 */
  it('两端与桶高全缺时说的是「没有分布」，不是「不知道横跨哪一段」', () => {
    const nothing = blockOf({
      by_column: [{ key: '湿度', bins: [], low: null, high: null, marks: [] }],
    })
    const wrapper = mount(BinsBlock, { props: { block: nothing } })

    expect(wrapper.find('.dt-ml-bins__note').text()).toBe('当前列暂无分布数据')
  })

  /** 验证存在数值范围但无频数时给出明确提示。 */
  it('有轴没柱时说清一根柱都没有', () => {
    const empty = blockOf({
      by_column: [{ key: '湿度', bins: [], low: 0, high: 9, marks: [] }],
    })
    const wrapper = mount(BinsBlock, { props: { block: empty } })

    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '横轴 0 ~ 9，暂无可展示的频数',
    )
  })

  /** 验证全部频数为零时仍保留坐标轴与箱数说明。 */
  it('全零的柱照旧有轴与结论', () => {
    const zeros = blockOf({
      by_column: [{ key: '湿度', bins: [0, 0, 0], low: 0, high: 3, marks: [] }],
    })
    const wrapper = mount(BinsBlock, { props: { block: zeros } })

    expect(wrapper.findAll('.dt-ml-hist__bar-kept')).toHaveLength(0)
    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '横轴 0 ~ 3，共 3 个箱',
    )
  })

  /** 验证范围非 0–1 的少箱数据仍按分布直方图绘制。 */
  it('两端不是 0–1 的两根柱仍是分布，不许当成空值率', () => {
    const residual = blockOf({
      by_column: [
        {
          key: '残差',
          bins: [4, 6],
          low: -1,
          high: 1,
          marks: [],
          off_axis: null,
        },
      ],
    })
    const wrapper = mount(BinsBlock, { props: { block: residual } })

    expect(wrapper.find('.dt-ml-hist__bar-kept').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-bars__row').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '横轴 -1 ~ 1，共 2 个箱',
    )
  })

  /** 验证仅有一列时不渲染展开按钮并显示总数摘要。 */
  it('只有一列时不摆展开键', () => {
    const wrapper = mount(BinsBlock, { props: { block: FILTER } })

    expect(wrapper.find('.dt-ml-bins__toggle').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-bins__summary').text()).toBe(
      '共 1 列，已显示 1 列。',
    )
  })
})

/** 多列折叠展开、上限提示与长列名展示测试组。 */
describe('多列与截断', () => {
  const many = blockOf({
    by_column: Array.from({ length: 8 }, (_, seat) => ({
      key: `列${seat}`,
      bins: [seat + 1],
      low: 0,
      high: 10,
      marks: [],
      off_axis: null,
    })),
  })

  /** 验证多列场景默认折叠显示前两列并提供展开按钮。 */
  it('首屏只画前两列，其余收在展开键后面', () => {
    const wrapper = mount(BinsBlock, { props: { block: many } })

    expect(wrapper.findAll('.dt-ml-bins__cell')).toHaveLength(2)
    expect(wrapper.find('.dt-ml-bins__toggle').text()).toBe(
      '展开另外 6 列的分布',
    )
  })

  /** 验证点击展开后显示全部列并切换为收起文案。 */
  it('展开之后八列都画出来', async () => {
    const wrapper = mount(BinsBlock, { props: { block: many } })
    await wrapper.find('.dt-ml-bins__toggle').trigger('click')

    expect(wrapper.findAll('.dt-ml-bins__cell')).toHaveLength(8)
    expect(wrapper.find('.dt-ml-bins__toggle').text()).toBe('收起其余各列')
  })

  /** 验证列数触及展示上限时提示可能存在未显示列。 */
  it('列数触到上限时说清可能还有列没画出来', () => {
    const wrapper = mount(BinsBlock, { props: { block: many } })

    expect(wrapper.find('.dt-ml-bins__summary').text()).toBe(
      '共 8 列，已显示 2 列。已达到 8 列的显示上限，部分列可能未显示。',
    )
  })

  /** 验证超长列名通过提示组件展示完整内容。 */
  it('极长的中文列名收成省略号，全名挂在 tooltip 上', () => {
    const long = '很长的台账列名字第一列很长的台账列名字第二列'
    const wrapper = mount(BinsBlock, {
      props: {
        block: blockOf({
          by_column: [{ key: long, bins: [1, 2], low: 0, high: 10, marks: [] }],
        }),
      },
    })

    expect(wrapper.find('.dt-ml-bins__label').text()).toBe(long)
    expect(
      wrapper.find('.dt-ml-bins__name').attributes('aria-describedby'),
    ).toBeTruthy()
  })
})

/** 比率模式横条图展示与结论计算测试组。 */
describe('比率档', () => {
  /** 验证单值 0–1 比率数据使用横条图而非直方图渲染。 */
  it('每列一个铺在 0–1 上的数时改走横条，不画直方图', () => {
    const wrapper = mount(BinsBlock, { props: { block: RATIO } })

    expect(wrapper.findAll('.dt-ml-bars__row')).toHaveLength(2)
    expect(wrapper.find('.dt-ml-hist__summary').exists()).toBe(false)
  })

  /** 验证阈值标线在横条图上渲染为竖线并显示标签。 */
  it('阈值那条线画成横条上的一条竖线', () => {
    const wrapper = mount(BinsBlock, { props: { block: RATIO } })

    expect(wrapper.find('.dt-ml-bars__rule--threshold').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-bars__mark-text').text()).toBe('阈值')
  })

  /** 验证结论说明点名最高列并统计超过阈值的列数。 */
  it('结论那行点名最高的列，并数清几列越过阈值', () => {
    const wrapper = mount(BinsBlock, { props: { block: RATIO } })

    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '「露点」的空值率最高：75%。阈值 50%，1 列超过上限。',
    )
  })

  /** 验证无列超过阈值时结论明确说明无超限列。 */
  it('一列都没越过阈值时明说没有，不含糊', () => {
    const safe = blockOf({
      by_column: [
        { key: '露点', bins: [0.25], low: 0, high: 1, marks: [RATIO_MARK] },
      ],
    })
    const wrapper = mount(BinsBlock, { props: { block: safe } })

    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '「露点」的空值率最高：25%。阈值 50%，无列超过上限。',
    )
  })

  /** 验证前后双比率采用对比展示并格式化为箭头连接文本。 */
  it('转前转后两个数走前后对比，读数写成一条', () => {
    const wrapper = mount(BinsBlock, { props: { block: PAIRED } })

    expect(wrapper.find('.dt-ml-bars__num').text()).toBe('0.25 → 0.5')
    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '「湿度」的空值率最高：25% → 50%。',
    )
  })

  /** 验证数据质量比率块使用横条图而非直方图绘制。 */
  it('空的格那一块走横条，一根直方柱都不画', () => {
    const wrapper = mount(BinsBlock, { props: { block: QUALITY } })

    expect(wrapper.findAll('.dt-ml-bars__row')).toHaveLength(2)
    expect(wrapper.find('.dt-ml-hist__summary').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-hist__bar-kept').exists()).toBe(false)
  })

  /** 验证空值与转换失败占比拆分为两段并在图例中各自命名。 */
  it('空的格与转坏的格分成两段，图例上各站一个名字', () => {
    const wrapper = mount(BinsBlock, { props: { block: QUALITY } })
    const keys = wrapper
      .findAll('.dt-ml-bars__keys li')
      .map((one) => one.text())

    expect(keys).toEqual(['空的格', '转坏的格'])
    const rows = wrapper.findAll('.dt-ml-bars__row')
    expect(rows[1]?.findAll('.dt-ml-bars__piece').length).toBe(2)
  })

  /** 验证结论说明按两段分别展示占比且不重复计数。 */
  it('结论那行把两段各印一次，不把同一撮数两遍', () => {
    const wrapper = mount(BinsBlock, { props: { block: QUALITY } })

    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '「散射辐照度」的空值率最高：37.5%，其中空的格 37.5%、转坏的格 0%。',
    )
    expect(wrapper.find('.dt-ml-bars__num').text()).toBe('0.375')
  })

  /** 验证最高列按两段占比之和选取而非仅比较第一段。 */
  it('挑最高那一列按两段之和，不只看第一段', () => {
    const wrapper = mount(BinsBlock, {
      props: {
        block: blockOf({
          by_column: [
            {
              key: '温度',
              bins: [0.3, 0.0],
              labels: ['空的格', '转坏的格'],
              low: 0.0,
              high: 1.0,
              marks: [],
              off_axis: null,
            },
            {
              key: '湿度',
              bins: [0.05, 0.4],
              labels: ['空的格', '转坏的格'],
              low: 0.0,
              high: 1.0,
              marks: [],
              off_axis: null,
            },
          ],
        }),
      },
    })

    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '「湿度」的空值率最高：45%，其中空的格 5%、转坏的格 40%。',
    )
  })

  /** 验证未配置阈值的取数质量块不绘制参考线。 */
  it('取数那一步没有阈值可比，一条参考线都不画', () => {
    const wrapper = mount(BinsBlock, { props: { block: QUALITY } })

    expect(wrapper.find('.dt-ml-bars__rule').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-bars__mark').exists()).toBe(false)
  })

  /** 验证零行数据时将空值率显示为占位符而非 0。 */
  it('零行的帧上空值率算不出来：画成「—」而不是 0', () => {
    const blank = blockOf({
      by_column: [{ key: '湿度', bins: [], low: 0.0, high: 1.0, marks: [] }],
    })
    const wrapper = mount(BinsBlock, { props: { block: blank } })

    expect(wrapper.find('.dt-ml-bins__note').text()).toBe(
      '当前步骤无数据行，无法计算各列的空值率。',
    )
    expect(wrapper.find('.dt-ml-bars__num').text()).toBe('—')
  })
})
