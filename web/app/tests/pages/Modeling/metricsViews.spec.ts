/** @fileoverview 评估结果视图的派发规则、子视图渲染、报告块联动、键空间隔离与分类逐类总账验证。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ResultView from '@/pages/Modeling/Canvas/components/ResultView.vue'

// 不对称二分类混淆矩阵夹具
const ASYMMETRIC = [
  [5, 3],
  [1, 9],
]

/**
 * 包装评估指标载荷为结果视图输入结构。
 * @param body 指标视图载荷主体
 */
function payloadOf(body: Record<string, unknown>): Record<string, unknown> {
  return { metrics: { kind: 'metrics', ...body } }
}

/**
 * 按指标载荷挂载结果视图组件。
 * @param body 指标视图载荷主体
 */
function screen(body: Record<string, unknown>) {
  return mount(ResultView, { props: { payload: payloadOf(body) } })
}

// 分类评估基础载荷夹具
const CLASSIFY = {
  task: 'classification',
  metrics: { accuracy: 14 / 18, precision: 9 / 12, recall: 9 / 10, f1: 0.8182 },
  labels: ['0', '1'],
  matrix: ASYMMETRIC,
}

/** 验证不同评估载荷对应的视图派发与空值边界表现。 */
describe('派发', () => {
  /** 验证评估摘要以普通文本展示读数且不包含评级色块。 */
  it('评估摘要以普通文本显示读数，移除评级色块和分档提示', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { r2: 0.128, mape: 8.4 },
    })
    const list = wrapper.get('.dt-ml-metrics__list')
    expect(list.text()).toContain('0.128')
    expect(list.text()).toContain('8.400%')
    expect(list.find('.dt-tag').exists()).toBe(false)
    expect(list.html()).not.toContain('算好')
  })

  /** 验证存在混淆矩阵时渲染分类评估视图。 */
  it('有混淆矩阵就画分类那一屏', () => {
    const wrapper = screen(CLASSIFY)

    expect(wrapper.find('.dt-ml-matrix__board').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-regress').exists()).toBe(false)
  })

  /** 验证分类矩阵说明其统计结果为本次评估实得且不受试算阈值影响。 */
  it('这一张矩阵写明数的是打分真判出来的那份结果', () => {
    const text = screen(CLASSIFY).find('.dt-ml-matrix__caption').text()

    expect(text).toContain('本次评估的实际结果')
    expect(text).toContain('调整试算阈值不会改变该矩阵')
  })

  /** 验证存在真值与预测值对时渲染散点回归视图。 */
  it('有真值预测对就画散点那一屏', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { r2: 0.9 },
      pairs: [
        [1, 1.1],
        [2, 1.9],
      ],
    })

    expect(wrapper.findAll('.dt-ml-scatter__dots')).toHaveLength(2)
    expect(wrapper.find('.dt-ml-matrix__board').exists()).toBe(false)
  })

  /** 验证交叉验证指标渲染为两条分布横条。 */
  it('交叉验证的四个标量画成两条横条，不是空白', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: {
        folds: 4,
        score_mean: 0.82,
        score_std: 0.03,
        score_worst: 0.7,
      },
    })

    expect(wrapper.findAll('.dt-ml-bars__row')).toHaveLength(2)
    expect(wrapper.text()).toContain('最差一折')
    expect(wrapper.find('.dt-ml-regress').exists()).toBe(false)
  })

  /** 验证分类任务的交叉验证仍派发折数视图而不展示空矩阵。 */
  it('交叉验证跑在分类模型上时仍画折数那一屏，不画空矩阵', () => {
    const wrapper = screen({
      task: 'classification',
      metrics: {
        folds: 4,
        score_mean: 0.82,
        score_std: 0.03,
        score_worst: 0.7,
      },
    })

    expect(wrapper.find('.dt-ml-matrix__board').exists()).toBe(false)
    expect(wrapper.findAll('.dt-ml-bars__row')).toHaveLength(2)
  })

  /** 验证按特征列名组织的重要性指标渲染为排行条而非指标卡。 */
  it('按列名建键的那一份画成排行条，不摆指标卡', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { humidity: 0.12, power: 0.31 },
    })

    expect(wrapper.find('.dt-ml-metrics__list').exists()).toBe(false)
    expect(wrapper.findAll('.dt-ml-bars__row')).toHaveLength(2)
  })

  /** 验证特征重要性按数值降序排列。 */
  it('重要性按降序画，最重要的排在最上面', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { humidity: 0.12, power: 0.31, noise: -0.02 },
    })

    const names = wrapper.findAll('.dt-ml-bars__label').map((one) => one.text())
    expect(names).toEqual(['power', 'humidity', 'noise'])
  })

  /** 验证负重要性特征以斜纹样式与文字共同标识。 */
  it('打乱反而没变差的那几列标成噪声列，不只靠颜色', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { power: 0.31, noise: -0.02 },
    })

    expect(wrapper.findAll('.dt-ml-bars__piece--dropped')).toHaveLength(1)
    expect(wrapper.text()).toContain('负值（斜纹）表示置换后评分上升')
  })

  /** 验证仅包含基础标量指标时只展示指标卡片。 */
  it('只有几个标量、连图都画不出来时就只摆指标卡', () => {
    const wrapper = screen({ task: '', metrics: { mae: 3 } })

    expect(
      wrapper.findAll('.dt-ml-metrics__name').map((o) => o.text()),
    ).toEqual(['MAE'])
    expect(wrapper.find('.dt-ml-bars__row').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-scatter__dots').exists()).toBe(false)
  })

  /** 验证交叉验证仅含平均分时省略最差折横条与离散比说明。 */
  it('交叉验证只带回平均分时不硬画最差那一条', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { folds: 2, score_mean: 0.5 },
    })

    expect(wrapper.findAll('.dt-ml-bars__row')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('标准差与平均分绝对值之比')
  })

  /** 验证平均分为零时跳过离散比计算且不输出无穷值。 */
  it('平均分为 0 时不报标准差与平均分绝对值之比', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { folds: 3, score_mean: 0, score_std: 0.1, score_worst: -0.2 },
    })

    expect(wrapper.text()).not.toContain('标准差与平均分绝对值之比')
    expect(wrapper.text()).not.toContain('Infinity')
  })

  /** 验证空值重要性排在末尾并显示破折号。 */
  it('某一列的重要性算不出来时排在最后，读数写「—」', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { power: 0.3, broken: null, humidity: 0.1 },
    })

    const names = wrapper.findAll('.dt-ml-bars__label').map((o) => o.text())
    const reads = wrapper.findAll('.dt-ml-bars__num').map((o) => o.text())
    expect(names).toEqual(['power', 'humidity', 'broken'])
    expect(reads).toEqual(['0.3', '0.1', '—'])
  })

  /** 验证空指标对象渲染空态提示。 */
  it('什么都没带回来时说一句，不是一片空白', () => {
    const wrapper = screen({ task: 'regression', metrics: {} })

    expect(wrapper.text()).toContain('当前步骤暂无评估指标')
  })

  /** 验证重要性恰好为零的列在图下汇总点名而非展示空轨道。 */
  it('恰好 0 分的列不摆成空轨道，改成图下点名', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { power: 0.31, noise: 0, uptime: 0 },
    })

    const names = wrapper.findAll('.dt-ml-bars__label').map((o) => o.text())
    expect(names).toEqual(['power'])
    expect(wrapper.text()).toContain('以下 2 列置换后评分不变')
    expect(wrapper.text()).toContain('noise、uptime')
  })

  /** 验证全部特征重要性均为零时输出评分未变化说明。 */
  it('一列都没用上时空态说的是没用上，不是没算出来', () => {
    const wrapper = screen({ task: 'regression', metrics: { a: 0, b: 0 } })

    expect(wrapper.text()).toContain('各特征置换后模型评分均未变化')
    expect(wrapper.text()).not.toContain('暂无特征重要性结果')
  })

  /** 验证零重要性列超出展示上限时提示省略列数。 */
  it('没用上的列多到点不过来时补一句还有多少', () => {
    const many = Object.fromEntries(
      Array.from({ length: 15 }, (_, seat) => [`c${seat}`, 0]),
    )
    const wrapper = screen({
      task: 'regression',
      metrics: { power: 0.3, ...many },
    })

    expect(wrapper.text()).toContain('以下 15 列置换后评分不变')
    expect(wrapper.text()).toContain('另有 3 列')
  })
})

/** 验证报告块与摘要同时展示时避免输出矛盾的缺失提示。 */
describe('同屏已经画出来的事不许再说没有', () => {
  /**
   * 构造评估端口的分项报告块夹具。
   * @param over 需覆盖的报告块字段
   */
  function blockOf(over: Record<string, unknown> = {}) {
    return {
      kind: 'breakdown',
      zone: 'charts',
      port: 'metrics',
      title: '逐折分数',
      tier: 1,
      payload: {
        label: '每折的分',
        items: [
          { name: '第 1 折', value: 0.9 },
          { name: '第 2 折', value: 0.7 },
        ],
      },
      ...over,
    }
  }

  /**
   * 挂载带报告块的结果视图并展开评估详情区域。
   * @param body 指标视图载荷主体
   * @param blocks 报告块列表
   */
  async function withBlocks(
    body: Record<string, unknown>,
    blocks: Record<string, unknown>[],
  ) {
    const wrapper = mount(ResultView, {
      props: {
        payload: payloadOf(body),
        report: { blocks, dropped: [], note: '' },
      },
    })
    await wrapper.find('.dt-ml-result__toggle').trigger('click')
    return wrapper
  }

  const FOLD_METRICS = {
    task: 'regression',
    metrics: { folds: 3, score_mean: 0.82, score_std: 0.03, score_worst: 0.7 },
  }

  /** 验证同屏已有逐折分数块时不再提示缺失逐折评分。 */
  it('逐折分数已经画在同屏时，不再说它没随摘要带回来', async () => {
    const wrapper = await withBlocks(FOLD_METRICS, [blockOf()])

    expect(wrapper.text()).toContain('第 1 折')
    expect(wrapper.text()).toContain('最差一折')
    expect(wrapper.text()).not.toContain('未提供逐折评分')
  })

  /** 验证仅含汇总标量时明确提示未提供逐折评分。 */
  it('老运行只有那四个标量时照旧说清逐折的分没带回来', () => {
    const wrapper = screen(FOLD_METRICS)

    expect(wrapper.text()).toContain('未提供逐折评分')
  })

  /** 验证报告块已提供指标内容时不提示暂无评估指标。 */
  it('指标搬进块里之后不许再报「没有产出任何指标」', async () => {
    const wrapper = await withBlocks({ task: 'regression', metrics: {} }, [
      blockOf({ title: '特征重要性' }),
    ])

    expect(wrapper.text()).toContain('特征重要性')
    expect(wrapper.text()).not.toContain('当前步骤暂无评估指标')
  })

  /** 验证摘要与当前端口报告块均为空时展示暂无评估指标。 */
  it('摘要与块双空才是真的什么都没有', async () => {
    const wrapper = await withBlocks({ task: 'regression', metrics: {} }, [
      blockOf({ port: 'other', title: '别的一路的账' }),
    ])

    expect(wrapper.text()).toContain('当前步骤暂无评估指标')
  })
})

/** 验证特征列名与常见指标名同名时的格式隔离。 */
describe('键空间冲突', () => {
  /** 验证同名特征的重要性格值按普通数值展示而非百分数。 */
  it('一列叫 mape 的重要性值不许被印成百分数', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { mape: 0.12, humidity: 0.3 },
    })

    const names = wrapper.findAll('.dt-ml-bars__label').map((o) => o.text())
    const reads = wrapper.findAll('.dt-ml-bars__num').map((o) => o.text())
    expect(names).toEqual(['humidity', 'mape'])
    expect(reads).toEqual(['0.3', '0.12'])
  })

  /** 验证与决定系数同名的特征重要性仍按排行条展示。 */
  it('一列叫 r2 的重要性值不许被套上 R² 的阈值染色', () => {
    const wrapper = screen({
      task: 'regression',
      metrics: { r2: 0.95, humidity: 0.3 },
    })

    expect(wrapper.find('.dt-ml-metrics__list').exists()).toBe(false)
    const names = wrapper.findAll('.dt-ml-bars__label').map((o) => o.text())
    expect(names).toEqual(['r2', 'humidity'])
  })
})

/** 验证分类评估视图的类别指标、占比对照、正类标识与空态处理。 */
describe('分类这一屏', () => {
  /** 验证分类表展示各类别支持度与 F1 分数。 */
  it('每类的支持度与 F1 都在表里', () => {
    const wrapper = screen(CLASSIFY)

    const text = wrapper.text()
    expect(text).toContain('支持度')
    expect(text).toContain('0.8182')
    expect(text).toContain('0.7143')
  })

  /** 验证图例同时标出真实占比与预测占比。 */
  it('真实占比与预测占比并排画，两侧各有名字', () => {
    const wrapper = screen(CLASSIFY)

    const legend = wrapper.findAll('.dt-ml-bars__keys li').map((o) => o.text())
    expect(legend).toContain('真实占比')
    expect(legend).toContain('预测占比')
  })

  /** 验证精确率与召回率匹配唯一类别时显示正类徽标。 */
  it('精确率与召回率对上哪一类，就给哪一类挂正类徽标', () => {
    const wrapper = screen(CLASSIFY)

    expect(wrapper.text()).toContain('正类：1')
  })

  /** 验证缺少实际正类样本时不显示正类徽标并给出提示。 */
  it('正类不在类目里时不画徽标，出一条明说的告警', () => {
    const wrapper = screen({
      task: 'classification',
      metrics: { accuracy: 1, precision: null, recall: null, f1: null },
      labels: ['0'],
      matrix: [[6]],
    })

    expect(wrapper.text()).toContain('没有实际正类样本')
    expect(wrapper.text()).not.toContain('正类：')
  })

  /** 验证两类精确率与召回率相同时提示无法确定正类。 */
  it('两类的精确率与召回率一样时说认不出正类，不硬挑一个', () => {
    const wrapper = screen({
      task: 'classification',
      metrics: { accuracy: 0.625, precision: 0.625, recall: 0.625, f1: 0.625 },
      labels: ['0', '1'],
      matrix: [
        [5, 3],
        [3, 5],
      ],
    })

    expect(wrapper.text()).toContain('无法从摘要确定正类')
    expect(wrapper.text()).not.toContain('正类：')
  })

  /** 验证测试集为空时展示空态说明且不绘制矩阵。 */
  it('测试集一行都没有时明说算不出来，不是一片空白', () => {
    const wrapper = screen({
      task: 'classification',
      metrics: { accuracy: null, precision: null, recall: null, f1: null },
      labels: [],
      matrix: [],
    })

    expect(wrapper.text()).toContain('测试集为空')
    expect(wrapper.find('.dt-ml-matrix__board').exists()).toBe(false)
  })

  /** 验证单类别数据仍渲染矩阵并标注该类为正类。 */
  it('只有一类时矩阵照画，那一类就是正类', () => {
    const wrapper = screen({
      task: 'classification',
      metrics: { accuracy: 1, precision: 1, recall: 1, f1: 1 },
      labels: ['1'],
      matrix: [[7]],
    })

    expect(wrapper.find('.dt-ml-matrix__board').exists()).toBe(true)
    expect(wrapper.text()).toContain('正类：1')
  })

  /** 验证分类四项核心指标以中文标签卡片展示。 */
  it('分类的四个指标仍摆成指标卡，中文名照旧', () => {
    const wrapper = screen(CLASSIFY)

    const names = wrapper
      .findAll('.dt-ml-metrics__name')
      .map((one) => one.text())
    expect(names).toEqual(['准确率', '精确率', '召回率', 'F1'])
  })
})

// 类别表现差异明显的分类评估夹具，用于验证排序
const RANKED = {
  task: 'classification',
  metrics: { accuracy: 0.8947 },
  labels: ['A', 'B'],
  matrix: [
    [90, 4],
    [8, 12],
  ],
}

/**
 * 提取逐类总账表格各行的单元格文本矩阵。
 * @param wrapper 已挂载的结果视图组件
 */
function ledgerRows(wrapper: ReturnType<typeof screen>): string[][] {
  return wrapper
    .findAll('.dt-ml-clf__ledger tbody tr')
    .map((row) => row.findAll('td').map((cell) => cell.text()))
}

/** 验证分类逐类总账的列定义、排序与最常错判去向展示。 */
describe('逐类总账', () => {
  /** 验证逐类总账仅包含类目、支持度、F1 与最常错判列。 */
  it('不复述矩阵已经印过的精确率与召回率', () => {
    const wrapper = screen(RANKED)

    const heads = wrapper
      .findAll('.dt-ml-clf__ledger th')
      .map((head) => head.text())
    expect(heads).toEqual(['类目', '支持度', 'F1', '最常错判成'])
  })

  /** 验证逐类总账默认按 F1 升序排列。 */
  it('默认按 F1 从低到高排，最弱的一类排在最上面', () => {
    const wrapper = screen(RANKED)

    expect(ledgerRows(wrapper).map((row) => row[0])).toEqual(['B', 'A'])
  })

  /** 验证点击表头可在升序与降序间切换列表排序。 */
  it('点表头换一列排', async () => {
    const wrapper = screen(RANKED)
    const heads = wrapper.findAll('.dt-ml-clf__ledger .dt-table__sort')

    expect(heads.map((head) => head.text())).toEqual([
      '支持度',
      'F1',
      '最常错判成',
    ])

    await heads[2]?.trigger('click')

    expect(ledgerRows(wrapper).map((row) => row[0])).toEqual(['A', 'B'])

    await heads[2]?.trigger('click')

    expect(ledgerRows(wrapper).map((row) => row[0])).toEqual(['B', 'A'])
  })

  /** 验证每类行展示错判次数最多的目标类别与样本行数。 */
  it('印这一类错得最多的去向与行数', () => {
    const wrapper = screen(RANKED)
    const rows = ledgerRows(wrapper)

    expect(rows[0]).toEqual(['B', '20', '0.6667', 'A 8 行'])
    expect(rows[1]).toEqual(['A', '94', '0.9375', 'B 4 行'])
  })

  /** 验证无错判的类别显示没有错判文案。 */
  it('一格都没错的类目写「没有错判」，不留一格空白', () => {
    const wrapper = screen({
      task: 'classification',
      metrics: { accuracy: 1 },
      labels: ['A', 'B'],
      matrix: [
        [9, 0],
        [0, 6],
      ],
    })

    expect(ledgerRows(wrapper).map((row) => row[3])).toEqual([
      '没有错判',
      '没有错判',
    ])
  })
})
