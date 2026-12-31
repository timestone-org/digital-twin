/** @fileoverview 验证分类概率报告块的图表分派、参考线行为、退化场景及阈值滑杆交互。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import BarList from '@/pages/Modeling/Canvas/components/BarList.vue'
import ReportBlocks from '@/pages/Modeling/Canvas/components/ReportBlocks.vue'
import ScatterPlot from '@/pages/Modeling/Canvas/components/ScatterPlot.vue'
import ThresholdSlider from '@/pages/Modeling/Canvas/components/ThresholdSlider.vue'
import type { ReportBlock } from '@/pages/Modeling/Canvas/scripts/reportBlocks'
import { reportOf } from '@/pages/Modeling/Canvas/scripts/reportBlocks'

/**
 * 将原始报告块列表解析为组件可用的块对象。
 * @param raw 原始报告块数组
 */
function blocksOf(raw: Record<string, unknown>[]): ReportBlock[] {
  return reportOf({ blocks: raw }).blocks
}

// ROC 曲线示例报告块
const ROC = {
  kind: 'breakdown',
  zone: 'charts',
  port: 'metrics',
  title: 'ROC 曲线',
  tier: 1,
  payload: {
    label: '横轴假正率、纵轴真正率；对角线是随机基准',
    unit: '',
    score_kind: '',
    baseline: null,
    items: [
      { name: '全判负类', threshold: null, fpr: 0.0, tpr: 0.0, value: 0.0 },
      { name: '0.900', threshold: 0.9, fpr: 0.0, tpr: 0.5, value: 0.5 },
      { name: '0.800', threshold: 0.8, fpr: 0.5, tpr: 0.5, value: 0.5 },
      { name: '0.400', threshold: 0.4, fpr: 0.5, tpr: 1.0, value: 1.0 },
      { name: '0.100', threshold: 0.1, fpr: 1.0, tpr: 1.0, value: 1.0 },
    ],
    is_primary: true,
  },
}

// PR 曲线示例报告块
const PR = {
  kind: 'breakdown',
  zone: 'charts',
  port: 'metrics',
  title: 'PR 曲线',
  tier: 1,
  payload: {
    label: '横轴召回率、纵轴精确率；基线是正类占比，类不平衡时它比 ROC 诚实',
    unit: '',
    score_kind: '',
    baseline: 0.5,
    items: [
      {
        name: '0.900',
        threshold: 0.9,
        recall: 0.5,
        precision: 1.0,
        value: 1.0,
      },
      {
        name: '0.800',
        threshold: 0.8,
        recall: 0.5,
        precision: 0.5,
        value: 0.5,
      },
      {
        name: '0.100',
        threshold: 0.1,
        recall: 1.0,
        precision: 0.5,
        value: 0.5,
      },
    ],
    is_primary: true,
  },
}

// 校准曲线示例报告块
const CALIBRATION = {
  kind: 'breakdown',
  zone: 'charts',
  port: 'metrics',
  title: '校准曲线',
  tier: 1,
  payload: {
    label: '横轴平均预测概率、纵轴实际正类率；对角线是完美校准',
    unit: '',
    score_kind: '',
    baseline: null,
    items: [
      {
        name: '0.1–0.2',
        value: 0.0,
        predicted: 0.1,
        actual: 0.0,
        count: 1,
        is_sparse: true,
        low: 0.1,
        high: 0.2,
      },
      {
        name: '0.9–1.0',
        value: 1.0,
        predicted: 0.9,
        actual: 1.0,
        count: 1,
        is_sparse: true,
        low: 0.9,
        high: 1.0,
      },
    ],
    is_primary: false,
  },
}

// 阈值网格示例报告块
const GRID = {
  kind: 'breakdown',
  zone: 'charts',
  port: 'metrics',
  title: '阈值网格',
  tier: 2,
  payload: {
    label:
      '每个阈值上的 TP / FP / TN / FN 与 F1；竖线按判成正类的行里最低的那个概率反推，与这一份指标卡切在同一刀上',
    unit: '',
    score_kind: '',
    baseline: 0.8,
    items: [
      {
        name: '0.900',
        threshold: 0.9,
        tp: 1,
        fp: 0,
        tn: 2,
        fn: 1,
        value: 2 / 3,
      },
      { name: '0.800', threshold: 0.8, tp: 1, fp: 1, tn: 1, fn: 1, value: 0.5 },
      { name: '0.400', threshold: 0.4, tp: 2, fp: 1, tn: 1, fn: 0, value: 0.8 },
      {
        name: '0.100',
        threshold: 0.1,
        tp: 2,
        fp: 2,
        tn: 0,
        fn: 0,
        value: 2 / 3,
      },
    ],
    is_primary: false,
  },
}

// 多分类无概率列示例说明块
const MULTICLASS_SCOPE = {
  kind: 'rows',
  zone: 'step',
  port: 'metrics',
  title: '评估口径',
  tier: 0,
  payload: {
    before: 4,
    after: 4,
    dropped: 0,
    dropped_blank: 0,
    ratio_configured: null,
    ratio_actual: null,
    funnel: [
      { name: '测试行数', value: 4, unit: '行', note: '' },
      { name: '类目数', value: 3, unit: '类', note: '' },
    ],
    by_column: [],
    notes: [
      {
        level: 'alert',
        text: '多分类不产概率列，ROC / PR / 校准曲线与阈值网格都要二分类。下面四个指标是单一阈值上的一张切片',
      },
    ],
  },
}

// 缺少概率列示例说明块
const NO_PROBA_SCOPE = {
  ...MULTICLASS_SCOPE,
  payload: {
    ...MULTICLASS_SCOPE.payload,
    notes: [
      {
        level: 'alert',
        text: '这份打分结果里没有可用的每行概率（y_proba 列缺失或有空值），ROC / PR / 校准曲线与阈值网格都画不出来。下面四个指标是单一阈值上的一张切片',
      },
    ],
  },
}

// 类别不平衡 PR 曲线示例报告块
const SKEWED_PR = {
  ...PR,
  payload: {
    ...PR.payload,
    baseline: 0.3,
    items: [
      { name: '0.950', threshold: 0.95, recall: 1 / 3, precision: 1, value: 1 },
      {
        name: '0.550',
        threshold: 0.55,
        recall: 1,
        precision: 0.6,
        value: 0.6,
      },
      {
        name: '0.050',
        threshold: 0.05,
        recall: 1,
        precision: 0.3,
        value: 0.3,
      },
    ],
  },
}

// 类别不平衡阈值网格示例数据
const SKEWED_GRID = {
  ...GRID.payload,
  baseline: 0.55,
  items: [
    { name: '0.950', threshold: 0.95, tp: 1, fp: 0, tn: 7, fn: 2, value: 0.5 },
    { name: '0.850', threshold: 0.85, tp: 1, fp: 1, tn: 6, fn: 2, value: 0.4 },
    {
      name: '0.750',
      threshold: 0.75,
      tp: 2,
      fp: 1,
      tn: 6,
      fn: 1,
      value: 2 / 3,
    },
    {
      name: '0.650',
      threshold: 0.65,
      tp: 2,
      fp: 2,
      tn: 5,
      fn: 1,
      value: 4 / 7,
    },
    { name: '0.550', threshold: 0.55, tp: 3, fp: 2, tn: 5, fn: 0, value: 0.75 },
    {
      name: '0.450',
      threshold: 0.45,
      tp: 3,
      fp: 3,
      tn: 4,
      fn: 0,
      value: 2 / 3,
    },
    { name: '0.350', threshold: 0.35, tp: 3, fp: 4, tn: 3, fn: 0, value: 0.6 },
    {
      name: '0.250',
      threshold: 0.25,
      tp: 3,
      fp: 5,
      tn: 2,
      fn: 0,
      value: 6 / 11,
    },
    { name: '0.150', threshold: 0.15, tp: 3, fp: 6, tn: 1, fn: 0, value: 0.5 },
    {
      name: '0.050',
      threshold: 0.05,
      tp: 3,
      fp: 7,
      tn: 0,
      fn: 0,
      value: 6 / 13,
    },
  ],
}

// 类别不平衡默认阈值对应的评估指标卡预期值
const SKEWED_CARD: readonly (readonly [string, string])[] = [
  ['准确率', '0.8'],
  ['精确率', '0.6'],
  ['召回率', '1'],
  ['F1', '0.75'],
]

// 参考阈值不在网格档位上的示例数据
const OFF_GRID = { ...SKEWED_GRID, baseline: 0.5405 }

// 参考阈值位于最高档位的示例网格
const OTHER_GRID = {
  ...GRID.payload,
  baseline: 0.9,
  items: [
    { name: '0.300', threshold: 0.3, tp: 2, fp: 2, tn: 0, fn: 0, value: 2 / 3 },
    { name: '0.500', threshold: 0.5, tp: 2, fp: 1, tn: 1, fn: 0, value: 0.8 },
    { name: '0.700', threshold: 0.7, tp: 1, fp: 1, tn: 1, fn: 1, value: 0.5 },
    { name: '0.900', threshold: 0.9, tp: 1, fp: 0, tn: 2, fn: 1, value: 2 / 3 },
  ],
}

// 全同概率时的单档阈值网格报告块
const FLAT_GRID = {
  ...GRID,
  payload: {
    ...GRID.payload,
    baseline: 0.5,
    items: [
      {
        name: '0.500',
        threshold: 0.5,
        tp: 2,
        fp: 2,
        tn: 0,
        fn: 0,
        value: 2 / 3,
      },
    ],
  },
}

/**
 * 挂载阈值滑杆组件。
 * @param payload 阈值网格载荷数据
 */
function slider(payload: Record<string, unknown> = GRID.payload) {
  return mount(ThresholdSlider, { props: { payload } })
}

/** 概率报告块到对应视图组件的映射契约。 */
describe('概率侧那四块各自的画法', () => {
  const wrapper = mount(ReportBlocks, {
    props: { blocks: blocksOf([ROC, PR, CALIBRATION, GRID]) },
  })

  /** 验证三条曲线均使用散点图组件而非横条图。 */
  it('三条曲线都走散点元件，一根横条都不剩', () => {
    expect(wrapper.findAllComponents(ScatterPlot)).toHaveLength(3)
    expect(wrapper.findComponent(BarList).exists()).toBe(false)
  })

  /** 验证阈值网格渲染为阈值滑杆组件。 */
  it('阈值网格走滑杆，不是六十根条子', () => {
    expect(wrapper.findComponent(ThresholdSlider).exists()).toBe(true)
  })

  /** 验证主次曲线与滑杆分别落入主体位与辅图格。 */
  it('ROC 与 PR 摆在主体位，校准与网格落进辅图格', () => {
    expect(wrapper.find('[data-lane="lead"]').text()).toContain('ROC 曲线')
    expect(wrapper.find('[data-lane="lead"]').text()).toContain('PR 曲线')
    expect(wrapper.find('[data-lane="aux"]').text()).toContain('校准曲线')
    expect(wrapper.find('[data-lane="aux"]').text()).toContain('阈值网格')
  })

  /** 验证曲线图不展示横条图专属的最值提示文案。 */
  it('横条那行结论不许跟到曲线上——那句话说的是最高的一档', () => {
    expect(wrapper.text()).not.toContain('最高「')
  })
})

/** 三条概率曲线的参考线与说明文案差异。 */
describe('三条曲线的参考几何各不相同', () => {
  /** 验证 ROC 曲线绘制对角参考线及坐标轴名称。 */
  it('ROC 画对角线，两条轴名各就各位', () => {
    const one = mount(ReportBlocks, { props: { blocks: blocksOf([ROC]) } })

    expect(one.find('.dt-ml-scatter__ideal').exists()).toBe(true)
    expect(one.find('.dt-ml-scatter__axis-name').text()).toBe('假正率')
    expect(one.find('.dt-ml-scatter__yaxis-name').text()).toBe('真正率')
  })

  /** 验证 PR 曲线不绘制对角线而绘制正类占比水平参考线。 */
  it('PR 不画对角线，改画正类占比那条横线', () => {
    const one = mount(ReportBlocks, {
      props: { blocks: blocksOf([SKEWED_PR]) },
    })

    expect(one.find('.dt-ml-scatter__ideal').exists()).toBe(false)
    expect(one.find('.dt-ml-scatter__rule--reference').exists()).toBe(true)
    expect(one.find('.dt-ml-scatter__rules text').text()).toBe('正类占比 0.3')
  })

  /** 验证校准曲线将低样本分箱标记为空心点并附带说明。 */
  it('校准曲线把不足十行的那几箱画成空心，并在图下说一句', () => {
    const one = mount(ReportBlocks, {
      props: { blocks: blocksOf([CALIBRATION]) },
    })

    expect(one.find('.dt-ml-scatter__hollow').exists()).toBe(true)
    expect(one.text()).toContain('共 2 个分箱，其中 2 个不足 10 个样本')
  })

  /** 验证曲线摘要说明双轴为 0 到 1 的比率。 */
  it('曲线两轴都是 0–1 的比率，图下那行照实写着', () => {
    const one = mount(ReportBlocks, { props: { blocks: blocksOf([ROC]) } })

    expect(one.find('.dt-ml-scatter__summary').text()).toBe(
      '共 5 个点；两轴都是 0 ~ 1 的比率，对角线是基准',
    )
  })

  /** 验证满档位的 ROC 曲线不误报项数截断告警。 */
  it('顶到上限的 ROC 不报截断，那是后端排好的档数', () => {
    const full = {
      ...ROC,
      payload: {
        ...ROC.payload,
        items: Array.from({ length: 60 }, (_, seat) => ({
          name: `${seat}`,
          threshold: seat / 60,
          fpr: seat / 60,
          tpr: seat / 60,
          value: 0,
        })),
      },
    }
    const one = mount(ReportBlocks, { props: { blocks: blocksOf([full]) } })

    expect(one.text()).not.toContain('项数顶到了上限')
  })
})

// 单一类别测试集概率评估统计块
const ONE_SIDED_STATS = {
  kind: 'breakdown',
  zone: 'stats',
  port: 'metrics',
  title: '概率评估',
  tier: 0,
  payload: {
    label: 'AUC = 全部不同概率值上按梯形法算的 ROC 下面积，0.5 等于瞎猜',
    unit: '',
    score_kind: '',
    baseline: null,
    items: [
      { name: 'AUC', key: 'auc', value: null, unit: '', score_kind: '' },
      {
        name: 'AP',
        key: 'average_precision',
        value: null,
        unit: '',
        score_kind: '',
      },
      {
        name: '正类「1」占比',
        key: 'positive_rate',
        value: 1.0,
        unit: '',
        score_kind: '',
      },
    ],
    notes: [
      {
        level: 'alert',
        text: '测试集里只有一类（或正类一次都没出现），AUC 与 AP 都无定义，ROC 与 PR 曲线也画不出来',
      },
    ],
  },
}

// 单一类别测试集阈值网格报告块
const ONE_SIDED_GRID = {
  ...GRID,
  payload: {
    ...GRID.payload,
    baseline: 0.1,
    items: [
      { name: '0.900', threshold: 0.9, tp: 1, fp: 0, tn: 0, fn: 3, value: 0.4 },
      { name: '0.100', threshold: 0.1, tp: 4, fp: 0, tn: 0, fn: 0, value: 1 },
    ],
  },
}

/** 单一类别测试集下的退化展示契约。 */
describe('只有一类时，算得出来的那两样照旧摆', () => {
  const wrapper = mount(ReportBlocks, {
    props: { blocks: blocksOf([ONE_SIDED_STATS, CALIBRATION, ONE_SIDED_GRID]) },
  })

  /** 验证无定义的 AUC 与 AP 显示为无定义并附原因说明。 */
  it('AUC 与 AP 印「无定义」而不是 0，那句为什么也摆出来', () => {
    expect(wrapper.text()).toContain('无定义')
    expect(wrapper.text()).toContain('AUC 与 AP 都无定义')
    expect(wrapper.text()).not.toContain('AUC0')
  })

  /** 验证缺少 ROC/PR 曲线时校准曲线与阈值滑杆仍正常展示。 */
  it('ROC 与 PR 一张都不摆，校准与滑杆照旧', () => {
    expect(wrapper.text()).not.toContain('ROC 曲线')
    expect(wrapper.findAllComponents(ScatterPlot)).toHaveLength(1)
    expect(wrapper.findComponent(ThresholdSlider).exists()).toBe(true)
  })

  /** 验证全为正类档位时的统计文案展示。 */
  it('一个负类都没有那一档，精确率满而准确率跟着召回率走', () => {
    expect(wrapper.text()).toContain('阈值为 0.100。共 4 个样本，分类正确 4 个')
  })
})

/** 缺失概率列时的空图说明契约。 */
describe('概率列不存在时这一整块不渲染', () => {
  /** 验证无概率场景不渲染曲线与滑杆并保留提示文案。 */
  it.each([
    ['多分类', MULTICLASS_SCOPE, '多分类不产概率列'],
    ['缺概率列', NO_PROBA_SCOPE, '没有可用的每行概率'],
  ])('%s 时一张曲线都不摆，只留那一句说明', (_name, block, text) => {
    const one = mount(ReportBlocks, { props: { blocks: blocksOf([block]) } })

    expect(one.findComponent(ScatterPlot).exists()).toBe(false)
    expect(one.findComponent(ThresholdSlider).exists()).toBe(false)
    expect(one.text()).toContain(text)
  })
})

/** 阈值滑杆默认档位、联动更新、参考线及清理契约。 */
describe('阈值滑杆', () => {
  /** 验证滑杆默认定位到评估参考阈值对应档位。 */
  it('默认停在打分时用的那一档，不是最左也不是最中间', () => {
    const wrapper = slider()

    expect(wrapper.find('input[type="range"]').element).toHaveProperty(
      'value',
      '2',
    )
    expect(wrapper.text()).toContain('当前为第 3 档，阈值为 0.800')
    expect(wrapper.text()).toContain('竖线表示评估时预测为正类的最低概率 0.800')
  })

  /** 验证滑杆具备键盘可访问属性及可读阈值文本。 */
  it('滑杆是原生 range，键盘能操作，读屏读得出阈值而不是档号', () => {
    const input = slider().find('input[type="range"]')

    expect(input.attributes('min')).toBe('0')
    expect(input.attributes('max')).toBe('3')
    expect(input.attributes('step')).toBe('1')
    expect(input.attributes('aria-valuetext')).toBe(
      '当前为第 3 档，阈值为 0.800',
    )
  })

  /** 验证拖动至最低档时矩阵与指标同步更新。 */
  it('拖到最左：矩阵四格与四个指标一起跟着走', async () => {
    const wrapper = slider()
    await wrapper.find('input[type="range"]').setValue(0)
    const cells = wrapper.findAll(
      '.dt-ml-matrix__cell--hit, .dt-ml-matrix__cell--miss',
    )

    expect(wrapper.text()).toContain('阈值为 0.100。共 4 个样本，分类正确 2 个')
    expect(cells.map((cell) => cell.text())).toEqual(['2', '0', '2', '0'])
    expect(wrapper.text()).toContain('低 0.7')
  })

  /** 验证拖动至最高档时汇总指标同步更新。 */
  it('拖到最右：只判中一行，精确率满而召回率掉一半', async () => {
    const wrapper = slider()
    await wrapper.find('input[type="range"]').setValue(3)

    expect(wrapper.text()).toContain('阈值为 0.900。共 4 个样本，分类正确 3 个')
    expect(wrapper.text()).toContain('高 0.1')
  })

  /** 验证不同档位对应的指标卡数值正确刷新。 */
  it.each([
    [0, '准确率', '0.5'],
    [0, '召回率', '1'],
    [3, '精确率', '1'],
    [3, '准确率', '0.75'],
  ])('拖到第 %s 档时「%s」印的是 %s', async (seat, label, text) => {
    const wrapper = slider()
    await wrapper.find('input[type="range"]').setValue(seat)
    const cards = wrapper.findAll('.dt-ml-stats__grid li')
    const found = cards.find((card) => card.text().startsWith(label))

    expect(found?.find('.dt-digits__text').text()).toBe(text)
  })

  /** 验证试算指标卡不附带阈值等级标签或染色。 */
  it('四个指标卡不套阈值染色，也不摆档位词', () => {
    const wrapper = slider()

    expect(wrapper.find('.dt-ml-stats__grid .dt-tag').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('一般')
  })

  /** 验证轨道底部展示阈值范围与操作方向说明。 */
  it('轨道底下写着网格两端那两档，顺带说清往右推是什么意思', () => {
    const text = slider().find('.dt-ml-threshold__ends').text()

    expect(text).toContain('最低 0.100')
    expect(text).toContain('最高 0.900')
    expect(text).toContain('向右移动可提高阈值')
  })

  /** 验证切换网格数据后滑杆重置到新参考阈值档位。 */
  it('换了一份网格就把手放开，重新停回打分时那一档', async () => {
    const wrapper = slider()
    await wrapper.find('input[type="range"]').setValue(0)
    expect(wrapper.text()).toContain('当前为第 1 档，阈值为 0.100')

    await wrapper.setProps({ payload: OTHER_GRID })

    expect(wrapper.text()).toContain('当前为第 4 档，阈值为 0.900')
  })

  /** 验证轨道参考竖线定位在评估参考阈值位置。 */
  it('轨道上那条竖线站在打分时那一档的位置上', () => {
    const mark = slider().find('.dt-ml-threshold__mark')
    const wide = slider(OTHER_GRID).find('.dt-ml-threshold__mark')

    expect(mark.attributes('style')).toBe('left: 66.67%;')
    expect(wide.attributes('style')).toBe('left: 100.00%;')
  })

  /** 验证拖动滑杆时参考竖线保持固定不动。 */
  it('拖动时竖线不跟着走，它标的是打分时那一档', async () => {
    const wrapper = slider()
    await wrapper.find('input[type="range"]').setValue(0)

    expect(wrapper.find('.dt-ml-threshold__mark').attributes('style')).toBe(
      'left: 66.67%;',
    )
  })

  /** 验证默认档位指标数值与评估指标卡完全一致。 */
  it('默认那一档印的四个数与 ② 区那张指标卡一字不差', () => {
    const wrapper = slider(SKEWED_GRID)
    const cards = wrapper.findAll('.dt-ml-stats__grid li')

    expect(wrapper.text()).toContain('当前为第 6 档，阈值为 0.550')
    for (const [label, text] of SKEWED_CARD) {
      const found = cards.find((card) => card.text().startsWith(label))
      expect(found?.find('.dt-digits__text').text()).toBe(text)
    }
  })

  /** 验证参考阈值命中网格档位时提示与参考值一致。 */
  it('打分那一刀就在网格上时，竖线那句不提「就近」', () => {
    const text = slider(SKEWED_GRID).text()

    expect(text).toContain('竖线表示评估时预测为正类的最低概率 0.550')
    expect(text).not.toContain('最接近的阈值')
    expect(text).toContain('当前阈值与评估参考值一致')
  })

  /** 验证参考阈值未命中网格档位时明确提示就近定位。 */
  it('打分那一刀不在网格上时，说清是就近站的、数会有出入', () => {
    const text = slider(OFF_GRID).text()

    expect(text).toContain('标示最接近的阈值 0.550')
    expect(text).toContain('试算指标可能与原始评估结果不同')
  })

  /** 验证参考阈值提示文案将其描述为评估反推值而非用户配置超参。 */
  it('两句话都不许把反推值说成用户配的那个超参', () => {
    const text = slider(SKEWED_GRID).text()

    expect(text).not.toContain('打分时用的是')
    expect(text).toContain('评估时预测为正类的最低概率为 0.55')
  })

  /** 验证全同概率下两点 ROC 曲线仍正常渲染。 */
  it('全同概率时 ROC 只剩两个点，仍画得出来', () => {
    const flat = {
      ...ROC,
      payload: {
        ...ROC.payload,
        items: [
          { name: '全判负类', threshold: null, fpr: 0, tpr: 0, value: 0 },
          { name: '0.500', threshold: 0.5, fpr: 1, tpr: 1, value: 1 },
        ],
      },
    }
    const one = mount(ReportBlocks, { props: { blocks: blocksOf([flat]) } })

    expect(one.find('.dt-ml-scatter__summary').text()).toContain('共 2 个点')
    expect(one.find('.dt-ml-scatter__blank').exists()).toBe(false)
  })

  /** 验证单档阈值网格下渲染滑杆且不报错。 */
  it('全同概率时只有一档，滑杆推不动也不出错', () => {
    const wrapper = slider(FLAT_GRID.payload)

    expect(wrapper.find('input[type="range"]').attributes('max')).toBe('0')
    expect(wrapper.text()).toContain('阈值为 0.500。共 4 个样本，分类正确 2 个')
  })

  /** 验证空阈值网格时不渲染滑杆与文案。 */
  it('一档阈值都没有时整块不摆，不留一个空滑杆', () => {
    const wrapper = slider({ ...GRID.payload, items: [] })

    expect(wrapper.find('input[type="range"]').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  /** 验证滑杆挂载、拖动及卸载过程不遗留全局事件监听或 DOM。 */
  it('挂载与拖动都不往 window / document 上挂监听，卸载后也不留痕', async () => {
    const onWindow = vi.spyOn(window, 'addEventListener')
    const onDocument = vi.spyOn(document, 'addEventListener')
    const wrapper = mount(ThresholdSlider, {
      props: { payload: GRID.payload },
      attachTo: document.body,
    })
    await wrapper.find('input[type="range"]').setValue(1)
    wrapper.unmount()

    expect(onWindow).not.toHaveBeenCalled()
    expect(onDocument).not.toHaveBeenCalled()
    expect(document.body.innerHTML).toBe('')
    onWindow.mockRestore()
    onDocument.mockRestore()
  })
})
