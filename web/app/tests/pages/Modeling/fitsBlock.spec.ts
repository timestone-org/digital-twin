/** @fileoverview 逐列拟合结果块的表格列展开、格式呈现、结论摘要、算式展示与空态降级验证。 */
import '@/testing/katexDom'
import { DtEmpty, DtTooltip } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import FitsBlock from '@/pages/Modeling/Canvas/components/FitsBlock.vue'
import type { ReportBlock } from '@/pages/Modeling/Canvas/scripts/reportBlocks'

/**
 * 按载荷与标题挂载逐列拟合结果块组件。
 * @param payload 拟合结果块载荷
 * @param title 块标题
 */
function blockOf(payload: Record<string, unknown>, title = '逐列填充') {
  const block: ReportBlock = {
    kind: 'fits',
    zone: 'table',
    port: 'frame',
    title,
    tier: 1,
    isPrimary: null,
    payload,
  }
  return mount(FitsBlock, { props: { block } })
}

// 均值填充拟合参数夹具
const FILL = {
  method: 'mean',
  train_rows: 4,
  total_rows: 8,
  by_column: [
    {
      key: '温度',
      params: { fill: 3.0, filled: 3, null_ratio_before: 0.375, fit_rows: 2 },
      skipped_reason: '',
    },
  ],
}

// 异常值截断拟合参数夹具
const CLIP = {
  method: 'zscore',
  train_rows: 4,
  total_rows: 8,
  by_column: [
    {
      key: '温度',
      params: {
        k: 1.0,
        mean: 2.5,
        sd: 1.118033988749895,
        q1: null,
        q3: null,
        low: 1.381966011250105,
        high: 3.618033988749895,
        clipped_low: 1,
        clipped_high: 5,
        untouched: 2,
        fit_rows: 4,
        train_low: 1.0,
        train_high: 4.0,
        all_low: 1.0,
        all_high: 60.0,
        beyond_train: true,
      },
      skipped_reason: '',
    },
  ],
}

// 标准化缩放拟合参数夹具
const SCALE = {
  method: 'zscore',
  train_rows: 4,
  total_rows: 8,
  by_column: [
    {
      key: '温度',
      params: {
        center: 2.5,
        scale: 1.118033988749895,
        fit_rows: 4,
        before_min: 1.0,
        after_min: -1.3416407864998738,
      },
      skipped_reason: '',
    },
  ],
}

// 主成分分析拟合参数夹具
const PCA = {
  method: 'pca',
  train_rows: 4,
  total_rows: 8,
  by_column: [
    {
      key: 'pc1',
      params: {
        explained: 0.8,
        cumulative: 0.8,
        terms: [
          { key: '温度', weight: 0.707107, center: 2.5 },
          { key: '湿度', weight: 0.707107, center: 2.5 },
        ],
        terms_total: 2,
      },
      skipped_reason: '',
    },
    {
      key: 'pc2',
      params: {
        explained: 0.2,
        cumulative: 1.0,
        terms: [
          { key: '湿度', weight: 0.707107, center: 2.5 },
          { key: '温度', weight: -0.707107, center: 2.5 },
        ],
        terms_total: 2,
      },
      skipped_reason: '',
    },
  ],
}

// 独热编码未命中行口径说明文本
const MISS_NOTE =
  '一个类目都没命中的行分两种：未见过的类目（含被 keep_top 砍掉的那几个）' +
  '与本来就是空。两种都落全零，但前者要调类目上限、后者要先填缺失'

// 独热编码拟合参数夹具
const ONE_HOT = {
  method: 'keep_top',
  train_rows: 8,
  total_rows: 8,
  by_column: [
    {
      key: '班次',
      params: {
        categories: 3,
        kept: 2,
        cut: 1,
        hit_rows: 6,
        unseen_rows: 1,
        blank_rows: 1,
        unseen_ratio: 0.125,
        blank_ratio: 0.125,
      },
      skipped_reason: '',
    },
  ],
}

/**
 * 提取渲染表格的表头文本列表。
 * @param wrapper 已挂载的拟合结果块组件
 */
function headers(wrapper: ReturnType<typeof blockOf>): string[] {
  return wrapper.findAll('th').map((one) => one.text())
}

/**
 * 提取渲染表格的单元格文本列表。
 * @param wrapper 已挂载的拟合结果块组件
 */
function cells(wrapper: ReturnType<typeof blockOf>): string[] {
  return wrapper.findAll('td').map((one) => one.text())
}

/** 验证逐列拟合表的列展开、格式化、溢出处理与滚动行为。 */
describe('逐列拟合表', () => {
  /** 验证参数列随输入数据字段动态生成。 */
  it('参数列按数据自适应展开，不是写死的一张表', () => {
    expect(headers(blockOf(FILL))).toEqual([
      '列',
      '填充值',
      '填了几格',
      '填前空值率',
      '拟合样本数',
    ])
    expect(headers(blockOf(ONE_HOT))).toEqual([
      '列',
      '类目数',
      '保留',
      '剔除',
      '命中行',
      '未知类别行数',
      '空值行',
      '未知类别占比',
      '空值占比',
    ])
  })

  /** 验证比率字段格式化为百分数，计数字段保留原样数值。 */
  it('比率按百分数印、计数按原样印', () => {
    expect(cells(blockOf(FILL))).toEqual(['温度', '3', '3', '37.5%', '2'])
  })

  /** 验证布尔值显示为是/否，空值显示为破折号而非零。 */
  it('布尔印成是否，读不出来的数印成「—」而不是 0', () => {
    const shown = cells(blockOf(CLIP))

    expect(shown[0]).toBe('温度')
    expect(shown[4]).toBe('—')
    expect(shown[5]).toBe('—')
    expect(shown[16]).toBe('是')
  })

  /** 验证超长列名提供完整悬停提示并保留显示文本。 */
  it('列名超过 12rem 收省略号，全名挂在 tooltip 上', () => {
    const long = '这是一个特别长的中文列名用来验证省略号与浮层是不是都在'
    const wrapper = blockOf({
      ...FILL,
      by_column: [{ key: long, params: { fill: 1 }, skipped_reason: '' }],
    })

    expect(wrapper.findComponent(DtTooltip).props('content')).toBe(long)
    expect(wrapper.find('.dt-ml-fits__label').text()).toBe(long)
  })

  /** 验证嵌套数组参数不会展开为独立表格列。 */
  it('嵌套的参数不成列：整个数组塞进单元格既读不出来也会撑垮表', () => {
    expect(headers(blockOf(PCA))).toEqual([
      '列',
      '解释方差',
      '累计解释方差',
      '项数',
    ])
  })

  /** 验证参数列较多时为表格设置最小宽度以支持横向滚动。 */
  it('列多了让表自己横滚，不把每一列压到读不出来', () => {
    expect(blockOf(CLIP).find('table.dt-table').attributes('style')).toContain(
      'min-width: 140rem',
    )
  })
})

/** 验证跳过原因列的按需显示规则。 */
describe('跳过理由', () => {
  const SKIPPED = {
    ...FILL,
    by_column: [
      { key: '温度', params: { fill: 3 }, skipped_reason: '' },
      {
        key: '湿度',
        params: { fill: null },
        skipped_reason: '整列都是空值，没有可用来学的行',
      },
    ],
  }

  /** 验证存在跳过列时显示原因列并展示具体文本。 */
  it('有列跳过时才摆理由那一列，并照实印原因', () => {
    const wrapper = blockOf(SKIPPED)

    expect(headers(wrapper)).toContain('没处理的原因')
    expect(cells(wrapper)).toEqual([
      '温度',
      '3',
      '—',
      '湿度',
      '—',
      '整列都是空值，没有可用来学的行',
    ])
  })

  /** 验证无跳过列时隐藏原因列。 */
  it('一列都没跳过时不摆那一列', () => {
    expect(headers(blockOf(FILL))).not.toContain('没处理的原因')
  })
})

// 系数与几率比拟合参数夹具
const ODDS = {
  method: 'logit',
  train_rows: 48,
  total_rows: 60,
  by_column: [
    {
      key: '负荷',
      params: { coef: 2.1207, sigma: 1.4142, odds_ratio: 8.3362 },
      skipped_reason: '',
    },
  ],
}

/** 验证几率比字段按倍数展示而不误格式化为百分数。 */
describe('几率比不是比率', () => {
  /** 验证几率比以数值倍数展示。 */
  it('e^β 按倍数印，不许乘 100 印成百分数', () => {
    const shown = cells(blockOf(ODDS, '系数与几率比'))

    expect(shown).toEqual(['负荷', '2.1207', '1.4142', '8.3362'])
    expect(shown.join()).not.toContain('%')
  })

  /** 验证表格中的几率比数值与下方算式数值一致。 */
  it('表上那个数与算式里的那个数逐字相同', () => {
    const wrapper = blockOf(ODDS, '系数与几率比')

    expect(headers(wrapper)).toContain('几率比')
    expect(wrapper.get('.dt-ml-fits__fx-row .katex-html').text()).toContain(
      'eβ=8.3362',
    )
    expect(cells(wrapper).at(-1)).toBe('8.3362')
  })

  /** 验证真实比率字段仍按百分数格式展示。 */
  it('真的是 0–1 比率的那几个键照旧印成百分数', () => {
    expect(cells(blockOf(FILL))[3]).toBe('37.5%')
    expect(cells(blockOf(ONE_HOT)).slice(-2)).toEqual(['12.5%', '12.5%'])
  })
})

/** 验证块标题与表格标题不重复。 */
describe('块标题与表名', () => {
  /** 验证块标题仅渲染一次且与表格 caption 文案不同。 */
  it('标题只印一遍：表自己的名字说的是另一件事', () => {
    const wrapper = blockOf(FILL, '系数与可比贡献')
    const title = wrapper.find('.dt-ml-fits__title').text()
    const caption = wrapper.find('caption').text()

    expect(title).toBe('系数与可比贡献')
    expect(caption).not.toBe(title)
    expect(wrapper.text().split('系数与可比贡献').length - 1).toBe(1)
  })
})

/** 验证拟合摘要结论对样本占比、跳过列数、截断与缺失方法名的处理。 */
describe('图下那行结论', () => {
  /**
   * 提取组件渲染的摘要结论文本。
   * @param payload 拟合结果块载荷
   */
  function summaryOf(payload: Record<string, unknown>): string {
    return blockOf(payload).find('.dt-ml-fits__summary').text()
  }

  /** 验证结论同时显示训练行数、总行数与占比。 */
  it('训练行与总行数一起印，且给出训练行占比', () => {
    expect(summaryOf(FILL)).toBe(
      '拟合方法：mean；使用 4 行训练样本拟合参数，并将参数应用于全部 8 行数据（训练样本占 50%）；' +
        '全部 1 列均已完成参数拟合',
    )
  })

  /** 验证训练行数与总行数相等时提示未划分训练集与测试集。 */
  it('两个数相等反而可疑：照实说这一步之前没有切分', () => {
    expect(summaryOf(ONE_HOT)).toContain(
      '训练样本共 8 行，与总行数一致。当前步骤之前未划分训练集和测试集，统计量根据全部样本计算',
    )
  })

  /** 验证总行数为零时说明无法计算占比而不显示 0%。 */
  it('总行数是 0 时说算不出占比，不印 0%', () => {
    const text = summaryOf({ ...FILL, train_rows: 0, total_rows: 0 })

    expect(text).toContain(
      '基于 0 行训练样本拟合。未记录总行数，无法计算样本占比',
    )
    expect(text).not.toContain('0%')
  })

  /** 验证结论中准确统计未拟合出参数的列数。 */
  it('跳过的列数进结论', () => {
    const text = summaryOf({
      ...FILL,
      by_column: [
        { key: '温度', params: { fill: 3 }, skipped_reason: '' },
        { key: '湿度', params: {}, skipped_reason: '整列都是空值' },
      ],
    })

    expect(text).toContain(
      '共 2 列，其中 1 列未拟合出参数。请查看表中各列的原因',
    )
  })

  /** 验证列数达到 60 列上限时提示已截断展示。 */
  it('触到 60 列上限时说清只列了前多少列', () => {
    const many = Array.from({ length: 60 }, (_, at) => ({
      key: `列${at}`,
      params: { fill: at },
      skipped_reason: '',
    }))

    expect(summaryOf({ ...FILL, by_column: many })).toContain(
      '已达到展示上限，仅显示前 60 列。',
    )
  })

  /** 验证方法名为空时省略拟合方法前缀文案。 */
  it('方法名没记下时那一句整段不印，不印一个空的「拟合方法：」', () => {
    expect(summaryOf({ ...FILL, method: '' })).not.toContain('拟合方法')
  })
})

/** 验证表格下方逐列数学算式的排版与边界条件。 */
describe('表下逐列的算式', () => {
  /**
   * 提取组件渲染的所有算式文本。
   * @param payload 拟合结果块载荷
   */
  function formulaTexts(payload: Record<string, unknown>): string[] {
    return blockOf(payload)
      .findAll('.dt-ml-fits__fx-row .katex-html')
      .map((one) => one.text())
  }

  /** 验证填充算式标注仅作用于空值行。 */
  it('填充值那一条写明它只作用在原值为空的行上', () => {
    expect(formulaTexts(FILL)).toEqual(['温度=3（原值为空的行）'])
  })

  /** 验证截断定界算式展示上下限夹紧形式。 */
  it('定界那一条是两头夹回去的原式', () => {
    expect(formulaTexts(CLIP)).toEqual(['温度=min(max(温度,1.382),3.618)'])
  })

  /** 验证标准化算式渲染为分子与分母分式。 */
  it('尺度那一条是分式，分子分母各自成段', () => {
    const wrapper = blockOf(SCALE)

    const fraction = wrapper.get('math mfrac')
    expect(fraction.get(':scope > :first-child').text()).toBe('(温度−2.5)')
    expect(fraction.get(':scope > :last-child').text()).toBe('1.118')
  })

  /** 验证主成分算式逐列展示且负权重使用减号连接。 */
  it('主成分一列一行，负权重走减号而不是「+ -0.7071」', () => {
    expect(formulaTexts(PCA)).toEqual([
      'pc1=0.7071⋅(温度−2.5)+0.7071⋅(湿度−2.5)',
      'pc2=0.7071⋅(湿度−2.5)−0.7071⋅(温度−2.5)',
    ])
  })

  /** 验证载荷项被截断时在算式末尾提示剩余项数。 */
  it('载荷被截断时式子尾巴上挂一个警示项，说清还剩几项', () => {
    const cut = {
      ...PCA,
      by_column: [
        {
          key: 'pc1',
          params: {
            terms: [{ key: '温度', weight: 0.5, center: 0 }],
            terms_total: 21,
          },
          skipped_reason: '',
        },
      ],
    }
    const wrapper = blockOf(cut)

    expect(
      wrapper.get('.dt-ml-fits__fx-row .katex-html').text().replace(/\s/g, ''),
    ).toContain('另有20项未显示')
  })

  /** 验证可比贡献与系数一并展示，跳过的列仅输出系数。 */
  it('可比贡献紧跟列系数，跳过的列只展示系数', () => {
    const coef = {
      method: 'ols',
      train_rows: 400,
      total_rows: 500,
      by_column: [
        {
          key: '温度',
          params: { coef: 3.21, sigma: 1.2, contribution: 3.852 },
          skipped_reason: '',
        },
        {
          key: '常数列',
          params: { coef: 0.5, sigma: 0, contribution: null },
          skipped_reason: '这一列没有起伏，可比贡献无从谈起',
        },
      ],
    }

    expect(headers(blockOf(coef))).toContain('可比贡献')
    expect(formulaTexts(coef)).toEqual([
      'β(温度)=3.21,∣β⋅σ∣=3.852',
      'β(常数列)=0.5',
    ])
  })

  /** 验证几率比算式接在系数后并渲染指数上标。 */
  it('几率比接在系数后面：logit 那一路要的是 e^β 那个读法', () => {
    const odds = {
      method: 'logit',
      train_rows: 400,
      total_rows: 500,
      by_column: [
        {
          key: '温度',
          params: { coef: 3.21, sigma: 1.2, odds_ratio: 24.7783 },
          skipped_reason: '',
        },
      ],
    }

    expect(blockOf(odds).get('math msup').text()).toBe('eβ')
    expect(formulaTexts(odds)).toEqual(['β(温度)=3.21,eβ=24.7783'])
  })

  /** 验证无法生成算式时不渲染算式区域。 */
  it('凑不出公式的块下面一段都不摆', () => {
    expect(blockOf(ONE_HOT).find('.dt-ml-fits__fx').exists()).toBe(false)
  })

  /** 验证缩放跨度为零时省略分式算式。 */
  it('跨度是 0 时不画那条分式：除数为零的式子是假数', () => {
    const flat = {
      ...SCALE,
      by_column: [
        { key: '温度', params: { center: 2.5, scale: 0 }, skipped_reason: '' },
      ],
    }

    expect(formulaTexts(flat)).toEqual([])
  })
})

/** 验证空载荷、异常字段与口径说明的退化展示。 */
describe('退化', () => {
  /** 验证空载荷展示空态而非空表格。 */
  it('payload 整包读不出来时摆空态，不摆一张空表', () => {
    const wrapper = blockOf({})

    expect(wrapper.findComponent(DtEmpty).props('title')).toBe(
      '当前步骤暂无可核对的拟合参数',
    )
    expect(wrapper.find('table.dt-table').exists()).toBe(false)
  })

  /** 验证列列表为空数组时展示空态。 */
  it('by_column 是空数组时同样摆空态', () => {
    expect(
      blockOf({ ...FILL, by_column: [] })
        .findComponent(DtEmpty)
        .exists(),
    ).toBe(true)
  })

  /** 验证参数全为空值时单元格统一显示破折号。 */
  it('params 全是 null 时格子全是「—」，一个 0 都不补', () => {
    const nulls = {
      ...FILL,
      by_column: [
        {
          key: '温度',
          params: { fill: null, filled: null, null_ratio_before: null },
          skipped_reason: '',
        },
      ],
    }

    expect(cells(blockOf(nulls))).toEqual(['温度', '—', '—', '—'])
  })

  /** 验证参数对象格式非法时仅展示列名列。 */
  it('params 整个读不出来时只剩列名那一列', () => {
    const broken = {
      ...FILL,
      by_column: [{ key: '温度', params: 'not-a-record', skipped_reason: '' }],
    }

    expect(headers(blockOf(broken))).toEqual(['列'])
    expect(cells(blockOf(broken))).toEqual(['温度'])
  })

  /** 验证结构化口径说明逐条渲染。 */
  it('块上挂着的口径说明逐条印出来', () => {
    const wrapper = blockOf({
      ...ONE_HOT,
      notes: [{ level: 'hint', text: MISS_NOTE }],
    })

    expect(
      wrapper.findAll('.dt-ml-fits__notes li').map((one) => one.text()),
    ).toEqual([MISS_NOTE])
  })

  /** 验证纯字符串格式的说明项正常渲染。 */
  it('写成纯字符串的那一句照收，不静静丢掉', () => {
    const wrapper = blockOf({ ...ONE_HOT, notes: [MISS_NOTE] })

    expect(
      wrapper.findAll('.dt-ml-fits__notes li').map((one) => one.text()),
    ).toEqual([MISS_NOTE])
  })

  /** 验证告警级说明优先展示并附带告警样式类。 */
  it('会读出错误结论的那一句自己带底与边，排在口径说明前面', () => {
    const wrapper = blockOf({
      ...ONE_HOT,
      notes: [
        { level: 'hint', text: MISS_NOTE },
        { level: 'alert', text: '这一列的类目被砍掉了一个' },
      ],
    })
    const listed = wrapper.findAll('.dt-ml-fits__notes li')

    expect(listed.map((one) => one.text())).toEqual([
      '这一列的类目被砍掉了一个',
      MISS_NOTE,
    ])
    expect(listed[0]?.classes()).toContain('dt-ml-fits__note--alert')
  })

  /** 验证无口径说明时隐藏说明区域。 */
  it('没有口径说明时那一段不摆', () => {
    expect(blockOf(ONE_HOT).find('.dt-ml-fits__notes').exists()).toBe(false)
  })

  /** 验证块标题渲染在组件顶部。 */
  it('块的标题印在最上面，认得出这是哪一张表', () => {
    expect(blockOf(FILL, '逐列定界').find('.dt-ml-fits__title').text()).toBe(
      '逐列定界',
    )
  })
})
