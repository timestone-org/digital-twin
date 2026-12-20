/**
 * @fileoverview 分项统计报告块的展示契约测试，覆盖指标卡、横条图、时间序列、
 * 正态 QQ 图、基准线、并列与空态处理以及说明与告警文案。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import BarList from '@/pages/Modeling/Canvas/components/BarList.vue'
import BreakdownBlock from '@/pages/Modeling/Canvas/components/BreakdownBlock.vue'
import ScatterPlot from '@/pages/Modeling/Canvas/components/ScatterPlot.vue'
import StatCards from '@/pages/Modeling/Canvas/components/StatCards.vue'
import { buildBreakdown } from '@/pages/Modeling/Canvas/scripts/breakdownParts'
import type { ReportBlock } from '@/pages/Modeling/Canvas/scripts/reportBlocks'

const LONG_NAME = '1#冷冻水泵出口温度与回水温度的差值折算后的读数' // 超长名称测试样例

const READOUT = '.dt-ml-stats__value .dt-digits__text' // 指标卡数值文本选择器

// 树模型结构与拟合分样例
const SHAPE_PAYLOAD = {
  label: '这片树长成什么样，以及它在训练集与测试集上各得几分',
  unit: '',
  score_kind: '',
  baseline: null,
  items: [
    { name: '树的棵数', value: 5, unit: '棵' },
    { name: '最深几层', value: 1, unit: '层' },
    { name: '叶子总数', value: 10, unit: '个' },
    { name: '训练集 R²', value: 0.9733333333333334, score_kind: 'r2' },
    { name: '测试集 R²', value: 0.9733333333333334, score_kind: 'r2' },
  ],
  notes: [
    {
      level: 'hint',
      text: '没有限深度：每棵树一直长到叶子纯为止，训练分必然贴着 1',
    },
  ],
}

// 特征重要性与波动样例
const IMPORTANCE_PAYLOAD = {
  label: '打乱一列后掉的分；不大于零 = 打乱反而没变差，是噪声列',
  unit: '',
  score_kind: '',
  baseline: 1,
  items: [
    { name: '第0列', value: 2.179754020813623, spread: 0.34848406987992697 },
    { name: '第1列', value: 0, spread: 0 },
  ],
  is_primary: true,
}

// 交叉验证逐折分数样例
const FOLD_PAYLOAD = {
  label: '每折的分：回归是 R²、分类是准确率',
  unit: '',
  score_kind: 'r2',
  baseline: 0.8,
  items: [
    { name: '第 1 折', value: 0.91 },
    { name: '第 2 折', value: 0.88 },
    { name: '第 3 折', value: 0.61 },
  ],
  is_primary: true,
}

/**
 * 构造分项统计报告块。
 * @param payload 报告块载荷
 * @param tier 展示层级
 */
function blockOf(payload: Record<string, unknown>, tier = 1): ReportBlock {
  return {
    kind: 'breakdown',
    zone: tier === 0 ? 'stats' : 'charts',
    port: '',
    title: '这一块',
    tier,
    isPrimary: null,
    payload,
  }
}

/**
 * 挂载分项统计报告块组件。
 * @param payload 报告块载荷
 * @param tier 展示层级
 */
function mounted(payload: Record<string, unknown>, tier = 1) {
  return mount(BreakdownBlock, { props: { block: blockOf(payload, tier) } })
}

/** 标量档分项统计渲染为指标卡测试组。 */
describe('标量档摆成指标卡', () => {
  /** 验证具名评估指标沿用摘要精度而普通列名保持默认精度。 */
  it('具名评估指标沿用训练摘要精度，普通列名保持原有读数', () => {
    const wrapper = mounted(
      {
        ...SHAPE_PAYLOAD,
        items: [
          { key: 'r2', name: 'R²', value: 0.1281064 },
          { key: 'mae', name: 'MAE', value: 3.1643719 },
          { key: 'mse', name: 'MSE', value: 17.3553 },
          { key: 'mape', name: 'MAPE', value: 28.131858, unit: '%' },
          { name: 'r2', value: 0.1281064 },
        ],
      },
      0,
    )
    expect(wrapper.findAll(READOUT).map((item) => item.text())).toEqual([
      '0.128',
      '3.164',
      '17.36',
      '28.132 %',
      '0.1281',
    ])
  })

  /** 验证不同量纲的标量项以指标卡而非横条图呈现。 */
  it('量纲各不相同的几个数不共用一根轴，走 ② 区那套指标卡', () => {
    const wrapper = mounted(SHAPE_PAYLOAD, 0)

    expect(wrapper.findComponent(BarList).exists()).toBe(false)
    expect(wrapper.findComponent(StatCards).exists()).toBe(true)
    expect(wrapper.findAll('.dt-ml-stats__grid li')).toHaveLength(5)
  })

  /** 验证标量指标卡按列名口径展示且不误套用指标阈值着色。 */
  it('指标卡按列名档摆：一项恰好叫 r2 也不许被套上那张阈值表的颜色', () => {
    const wrapper = mounted(
      { ...SHAPE_PAYLOAD, items: [{ name: 'r2', value: 0.3 }] },
      0,
    )

    expect(wrapper.findComponent(StatCards).props('space')).toBe('column')
    expect(wrapper.findAll('.dt-ml-stats__unit')).toHaveLength(0)
    expect(wrapper.text()).not.toContain('差')
  })

  /** 验证仅在对应项携带单位时显示单位文本。 */
  it('单位挂在各自那张卡上，不挂的那两张一个字都不多', () => {
    const texts = mounted(SHAPE_PAYLOAD, 0)
      .findAll(READOUT)
      .map((one) => one.text())

    expect(texts).toEqual(['5 棵', '1 层', '10 个', '0.9733', '0.9733'])
  })

  /** 验证摘要说明统计总项数与缺失情况。 */
  it('这一块一共几个数、缺几个，写在图下一行', () => {
    expect(mounted(SHAPE_PAYLOAD, 0).text()).toContain('共 5 个数，一个都不缺')
  })

  /** 验证空值项显示为无定义且计入不可计算数量。 */
  it('算不出来的写成「—」，不写 0', () => {
    const wrapper = mounted(
      {
        ...SHAPE_PAYLOAD,
        items: [
          { name: '训练集 R²', value: null, score_kind: 'r2' },
          { name: '树的棵数', value: 5, unit: '棵' },
        ],
      },
      0,
    )

    expect(wrapper.findAll(READOUT).map((one) => one.text())).toEqual([
      '无定义',
      '5 棵',
    ])
    expect(wrapper.text()).toContain('共 2 个数，其中 1 个算不出来')
  })

  /** 验证不可计算的值不附加单位文本。 */
  it('值算不出来时连单位都不挂：「无定义 棵」会被读成 0 棵', () => {
    const wrapper = mounted(
      {
        ...SHAPE_PAYLOAD,
        items: [{ name: '树的棵数', value: null, unit: '棵' }],
      },
      0,
    )

    expect(wrapper.find(READOUT).text()).toBe('无定义')
  })

  /** 验证存在波动字段时将散布信息与读数一并展示。 */
  it('散布跟读数摆在一处，没有散布的那几张一个 ± 都不多', () => {
    const texts = mounted(
      {
        ...SHAPE_PAYLOAD,
        items: [
          { name: '偏均值', value: 0.5, spread: 0.25 },
          { name: '树的棵数', value: 5 },
        ],
      },
      0,
    )
      .findAll(READOUT)
      .map((one) => one.text())

    expect(texts).toEqual(['0.5 ± 0.25', '5'])
  })

  /** 验证指标卡标题直接展示原始列名而不查指标中文映射表。 */
  it('卡片的名字用列名原文，不去查那张指标中文名表', () => {
    const wrapper = mounted(
      { ...SHAPE_PAYLOAD, items: [{ name: LONG_NAME, value: 1 }] },
      0,
    )

    expect(wrapper.find('.dt-ml-stats__name').text()).toBe(LONG_NAME)
  })

  /** 验证同名项各自独立渲染并生成唯一键。 */
  it('同名两项各摆各的卡，且各带各的键', () => {
    const payload = {
      ...SHAPE_PAYLOAD,
      items: [
        { name: 'R²', value: 0.9 },
        { name: 'R²', value: 0.4 },
      ],
    }

    expect(
      mounted(payload, 0)
        .findAll(READOUT)
        .map((one) => one.text()),
    ).toEqual(['0.9', '0.4'])
    expect(buildBreakdown(payload, 0).cards.map((card) => card.key)).toEqual([
      '0:R²',
      '1:R²',
    ])
  })

  /** 验证标量档基准值以说明文字展示。 */
  it('标量档的基准写成一句话，不画线——卡片上没有轴', () => {
    const wrapper = mounted({ ...SHAPE_PAYLOAD, baseline: 0.75 }, 0)

    expect(wrapper.text()).toContain('这批数的基准是 0.75')
  })
})

/** 成组数值分项统计渲染为横条图测试组。 */
describe('成组的数摆成横条', () => {
  /** 验证特征重要性与波动值同步展示在横条图中。 */
  it('逐列的重要性连波动一起画，读数与名字都是页面上的字', () => {
    const wrapper = mounted(IMPORTANCE_PAYLOAD)

    expect(wrapper.findComponent(BarList).props('items')).toHaveLength(2)
    expect(wrapper.text()).toContain('第0列')
    expect(wrapper.text()).toContain('2.1798 ± 0.3485')
  })

  /** 验证结论说明点名最高项与最低项。 */
  it('文字结论点名最高与最低那两项，并数出算不出来的', () => {
    expect(mounted(IMPORTANCE_PAYLOAD).text()).toContain(
      '共 2 项：最高「第0列」2.1798，最低「第1列」0',
    )
  })

  /** 验证基准落入量程时在横条图上绘制参考线。 */
  it('基准落得进量程时画成参考线，标签带它的值', () => {
    expect(
      mounted(FOLD_PAYLOAD).findComponent(BarList).props('reference'),
    ).toEqual({ value: 0.8, label: '基准 0.8' })
  })

  /** 验证基准超出量程时不绘参考线而改为文字说明。 */
  it('基准落在量程之外时不画到轴上，改成图下一行字', () => {
    const wrapper = mounted({
      ...IMPORTANCE_PAYLOAD,
      baseline: 0.9,
      items: [
        { name: '温度', value: 0.12, spread: 0.01 },
        { name: '湿度', value: 0.01, spread: 0 },
      ],
    })

    expect(wrapper.findComponent(BarList).props('reference')).toBeNull()
    expect(wrapper.text()).toContain(
      '基准是 0.9，落在这批数的量程之外，没有画到轴上',
    )
  })

  /** 验证负值项数量在结论中如实统计。 */
  it('负值数得出来：打乱反而变好的那几列是结论的一部分', () => {
    const wrapper = mounted({
      ...IMPORTANCE_PAYLOAD,
      baseline: null,
      items: [
        { name: '温度', value: 0.4 },
        { name: '湿度', value: -0.05 },
      ],
    })

    expect(wrapper.text()).toContain('最低「湿度」-0.05')
    expect(wrapper.text()).toContain('1 项是负的，画在零线左侧')
  })

  /** 验证被淘汰项使用非颜色辅助样式区分。 */
  it('淘汰掉的那几条另有一重非颜色编码', () => {
    const pieces = mounted({
      ...IMPORTANCE_PAYLOAD,
      baseline: null,
      items: [
        { name: '温度', value: 0.4, kept: true },
        { name: '湿度', value: 0.1, kept: false },
      ],
    })
      .findAll('.dt-ml-bars__piece')
      .map((one) => one.classes().join(' '))

    expect(pieces[0]).toContain('dt-ml-bars__piece--primary')
    expect(pieces[1]).toContain('dt-ml-bars__piece--dropped')
  })

  /** 验证横条图单位仅来源于载荷而不根据列名猜测。 */
  it('单位由 payload 给：一列恰好叫 mape 也不许被印上百分号', () => {
    const wrapper = mounted({
      ...IMPORTANCE_PAYLOAD,
      baseline: null,
      items: [{ name: 'mape', value: 0.12 }],
    })

    expect(wrapper.text()).toContain('0.12')
    expect(wrapper.text()).not.toContain('0.12%')
  })

  /** 验证整块共享统一单位时在横条图上展示该单位。 */
  it('整块共用一个单位时横条挂得上', () => {
    const wrapper = mounted({
      ...IMPORTANCE_PAYLOAD,
      unit: '行',
      baseline: null,
      items: [{ name: '甲', value: 40 }],
    })

    expect(wrapper.text()).toContain('40 行')
  })

  /** 验证逐项单位不一致时横条图不强行挂接单一单位。 */
  it('逐项单位各不相同时一个都不挂，不拿第一项的单位套全排', () => {
    const wrapper = mounted({
      ...IMPORTANCE_PAYLOAD,
      baseline: null,
      items: [
        { name: '甲', value: 40, unit: '行' },
        { name: '乙', value: 3, unit: '列' },
      ],
    })

    expect(wrapper.findComponent(BarList).props('unit')).toBe('')
  })
})

/** 按时间分格的分项统计渲染为时间序列测试组。 */
describe('按时刻分格的那一档走时间序列', () => {
  const HOUR = 3_600_000
  const SINCE = Date.UTC(2026, 0, 1, 0, 0)

  const DRIFT_PAYLOAD = {
    label: '每格取均值；整段偏移在直方图上会摊平成胖尾',
    unit: '',
    score_kind: '',
    baseline: null,
    items: [
      {
        name: '2026-01-01T00:00:00+00:00',
        value: -2,
        count: 12,
        since: SINCE,
        until: SINCE + HOUR,
      },
      {
        name: '2026-01-01T01:00:00+00:00',
        value: -2,
        count: 12,
        since: SINCE + HOUR,
        until: SINCE + 2 * HOUR,
      },
      {
        name: '2026-01-01T02:00:00+00:00',
        value: 2,
        count: 12,
        since: SINCE + 2 * HOUR,
        until: SINCE + 3 * HOUR,
      },
    ],
    is_primary: false,
  }

  /** 验证按时刻分格的数据绘制为折线时间序列而非横条。 */
  it('画成一路序列，不是一排以裸时刻串命名的横条', () => {
    const wrapper = mounted(DRIFT_PAYLOAD, 2)

    expect(wrapper.findComponent(BarList).exists()).toBe(false)
    expect(wrapper.find('.dt-ml-scatter__line').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('2026-01-01T00:00:00+00:00')
  })

  /** 验证时间序列横轴展示距起点的时长单位与分格均值说明。 */
  it('横轴是距起点的时长，起点连同单位写在轴名上', () => {
    const text = mounted(DRIFT_PAYLOAD, 2).text()

    expect(text).toContain('的小时数')
    expect(text).toContain('3 格，每格一个均值')
  })

  /** 验证时间序列模式不再展示横条图专属结论。 */
  it('横条那几句结论不跟着摆：它们说的是另一张图', () => {
    expect(mounted(DRIFT_PAYLOAD, 2).text()).not.toContain('共 3 项')
  })

  /** 验证不含时刻区间的数据仍按横条图绘制。 */
  it('没有时刻的那几块照旧走横条', () => {
    const wrapper = mounted(FOLD_PAYLOAD)

    expect(wrapper.findComponent(BarList).exists()).toBe(true)
    expect(wrapper.find('.dt-ml-scatter__line').exists()).toBe(false)
  })
})

/** 分位点数据渲染为正态 QQ 散点图测试组。 */
describe('分位点那一档走正态 QQ', () => {
  const QQ_PAYLOAD = {
    label: '实测分位对同均值同方差的正态分位',
    unit: '',
    score_kind: '',
    baseline: null,
    items: [
      { name: '0.010', value: -7.487423, expected: -5.246815, ratio: 0.009804 },
      { name: '0.245', value: -0.834923, expected: -1.470578, ratio: 0.245098 },
      { name: '0.500', value: 0.043611, expected: 0.114552, ratio: 0.5 },
      { name: '0.755', value: 1.12572, expected: 1.699682, ratio: 0.754902 },
      { name: '0.990', value: 6.671171, expected: 5.475919, ratio: 0.990196 },
    ],
    is_primary: false,
  }

  /** 验证分位点数据切换至散点图的正态 QQ 模式。 */
  it('画成散点的 qq 态，不是一排以分位数命名的横条', () => {
    const wrapper = mounted(QQ_PAYLOAD, 1)

    expect(wrapper.findComponent(BarList).exists()).toBe(false)
    expect(wrapper.findComponent(ScatterPlot).props('mode')).toBe('qq')
  })

  /** 验证正态 QQ 图渲染参考对角线。 */
  it('那条对角线画得出来：贴着它才叫接近正态', () => {
    expect(mounted(QQ_PAYLOAD, 1).find('.dt-ml-scatter__ideal').exists()).toBe(
      true,
    )
  })

  /** 验证图下说明概括点偏离对角线的形态特征。 */
  it('图下那句说的是点偏离对角线偏成了什么样，不是复述图名', () => {
    const text = mounted(QQ_PAYLOAD, 1).text()

    expect(text).toContain('厚尾特征')
    expect(text).toContain('少数误差较大的样本')
    expect(text).not.toContain('正态 QQ')
  })

  /** 验证正态 QQ 模式不再展示横条图专属结论。 */
  it('横条那几句结论不跟着摆：它们说的是另一张图', () => {
    expect(mounted(QQ_PAYLOAD, 1).text()).not.toContain('共 5 项')
  })

  /** 验证不含分位点的数据仍按横条图绘制。 */
  it('没有分位点的那几块照旧走横条', () => {
    const wrapper = mounted(FOLD_PAYLOAD)

    expect(wrapper.findComponent(BarList).exists()).toBe(true)
    expect(wrapper.findComponent(ScatterPlot).exists()).toBe(false)
  })
})

/** 各项数值并列时的结论措辞测试组。 */
describe('并列时不许把同一项说成两头', () => {
  /** 验证全部数值相等时统一说明相同取值而不列举最高最低。 */
  it('每一项都一样高时改一种说法，不点名最高与最低', () => {
    const text = mounted({
      ...FOLD_PAYLOAD,
      baseline: null,
      items: [
        { name: '0', value: 24 },
        { name: '1', value: 24 },
      ],
    }).text()

    expect(text).toContain('共 2 项：算得出来的 2 项一样高，都是 24')
    expect(text).not.toContain('最高')
    expect(text).not.toContain('最低')
  })

  /** 验证数值存在差异时照常点名最高与最低项。 */
  it('高低真的不同时照旧点名两端', () => {
    expect(mounted(FOLD_PAYLOAD).text()).toContain(
      '共 3 项：最高「第 1 折」0.91，最低「第 3 折」0.61',
    )
  })
})

/** 空集合、全空、全零、单项及截断边界测试组。 */
describe('四种「没有」各说各的', () => {
  /** 验证空列表展示空态说明且不渲染横条图。 */
  it('一项都没有时给空态，不是一片空白', () => {
    const wrapper = mounted({ ...IMPORTANCE_PAYLOAD, items: [] })

    expect(wrapper.text()).toContain('暂无分项统计')
    expect(wrapper.findComponent(BarList).exists()).toBe(false)
  })

  /** 验证全部为空值时提示没有可计算项。 */
  it('全 null 时说「没有一项算得出来」，不报一个最高项', () => {
    expect(
      mounted({
        ...IMPORTANCE_PAYLOAD,
        baseline: null,
        items: [
          { name: '甲', value: null },
          { name: '乙', value: null },
        ],
      }).text(),
    ).toContain('共 2 项，没有一项算得出来')
  })

  /** 验证全部为零时正常渲染横条而不视为空态。 */
  it('全零时照常摆条，不当成空态', () => {
    const wrapper = mounted({
      ...IMPORTANCE_PAYLOAD,
      baseline: null,
      items: [
        { name: '甲', value: 0 },
        { name: '乙', value: 0 },
      ],
    })

    expect(wrapper.findComponent(BarList).props('items')).toHaveLength(2)
    expect(wrapper.text()).toContain('算得出来的 2 项一样高，都是 0')
  })

  /** 验证仅有一项时只展示该项而不重复列为两端。 */
  it('只有一项时只报这一项，不把它说成一高一低', () => {
    expect(
      mounted({
        ...IMPORTANCE_PAYLOAD,
        baseline: null,
        items: [{ name: '甲', value: 3 }],
      }).text(),
    ).toContain('共 1 项：「甲」3')
  })

  /** 验证达到 60 项上限时提示已触及展示上限。 */
  it('顶到 60 项时说清后端可能还截过', () => {
    const many = Array.from({ length: 60 }, (_, seat) => ({
      name: `第${seat}列`,
      value: seat,
    }))

    expect(mounted({ ...IMPORTANCE_PAYLOAD, items: many }).text()).toContain(
      '已达到 60 项的展示上限',
    )
  })

  /** 验证未达到展示上限时不显示上限提示。 */
  it('没顶到上限时不摆那句话', () => {
    expect(mounted(IMPORTANCE_PAYLOAD).text()).not.toContain('顶到了上限')
  })

  /** 验证空载荷安全退化为空态且不抛出异常。 */
  it('payload 整包读不出来时退化成空态，不抛错', () => {
    expect(mounted({}).text()).toContain('暂无分项统计')
  })
})

/** 报告块口径说明与告警提示展示测试组。 */
describe('挂在块上的两档话', () => {
  /** 验证口径说明按提示级别样式展示。 */
  it('口径说明摆成一行灰字', () => {
    const wrapper = mounted(SHAPE_PAYLOAD, 0)

    expect(wrapper.findAll('.dt-ml-breakdown__note--hint')).toHaveLength(1)
    expect(wrapper.text()).toContain('没有限深度')
  })

  /** 验证告警文案优先排在口径说明之前并按告警级别样式渲染。 */
  it('告警整条摆出来，且排在口径说明前面', () => {
    const wrapper = mounted(
      {
        ...SHAPE_PAYLOAD,
        notes: [
          { level: 'hint', text: '口径这一句' },
          { level: 'alert', text: '这个模型把训练数据背下来了' },
        ],
      },
      0,
    )
    const notes = wrapper.findAll('[class*=dt-ml-breakdown__note]')

    expect(notes[0]?.classes()).toContain('dt-ml-breakdown__note--alert')
    expect(notes[0]?.text()).toBe('这个模型把训练数据背下来了')
  })

  /** 验证纯字符串形式的说明条目按提示级别兼容展示。 */
  it('后端把一句话写成纯字符串时也收得住', () => {
    const wrapper = mounted({ ...SHAPE_PAYLOAD, notes: ['旧写法那一句'] }, 0)

    expect(wrapper.findAll('.dt-ml-breakdown__note--hint')).toHaveLength(1)
    expect(wrapper.text()).toContain('旧写法那一句')
  })

  /** 验证无效或空正文的说明条目会被过滤。 */
  it('读不出正文的那一条丢掉：空气泡比没有更让人疑惑', () => {
    const wrapper = mounted(
      { ...SHAPE_PAYLOAD, notes: [{ level: 'alert', text: '' }, 7] },
      0,
    )

    expect(wrapper.findAll('[class*=dt-ml-breakdown__note]')).toHaveLength(0)
  })
})
