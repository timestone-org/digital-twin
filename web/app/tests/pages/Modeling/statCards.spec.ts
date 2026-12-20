/** @fileoverview 指标卡显示名称、值和单位，缺值与截断需明确标注。 */
import { DtCard, DtDigits, DtHelpTip, DtTag } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import StatCards from '@/pages/Modeling/Canvas/components/StatCards.vue'
import type { StatItem } from '@/pages/Modeling/Canvas/scripts/statCards'
import { MAX_STAT_CARDS } from '@/pages/Modeling/Canvas/scripts/statCards'

/**
 * 挂载指标卡组件。
 * @param items 待展示的指标项列表
 * @param space 指标命名空间
 */
function cardsOf(items: readonly StatItem[], space?: 'metric' | 'column') {
  return mount(StatCards, {
    props: space === undefined ? { items } : { items, space },
  })
}

// 回归评估指标测试样本
const REGRESSION: StatItem[] = [
  { key: 'r2', value: 0.9312 },
  { key: 'rmse', value: 3.4157 },
  { key: 'mae', value: 2.6 },
  { key: 'mape', value: 8.4 },
]

/** 验证指标卡不渲染评级标签。 */
describe('指标卡不显示评级', () => {
  /** 验证指标仅展示原值与单位而不附带评级标签。 */
  it('不同读数只显示原值与单位，包含负数和百分比', () => {
    const wrapper = cardsOf([
      { key: 'r2', value: -0.15 },
      { key: 'accuracy', value: 0.8 },
      { key: 'f1', value: 0.4 },
      { key: 'mape', value: 8.4 },
    ])
    expect(wrapper.findAllComponents(DtTag)).toHaveLength(0)
    expect(
      wrapper.findAllComponents(DtDigits).map((item) => item.props('value')),
    ).toEqual(['-0.150', '0.8', '0.4', '8.400'])
    expect(wrapper.get('.dt-ml-stats__unit').text()).toBe('%')
  })

  /** 验证带量纲的误差指标不渲染评级标签。 */
  it('跟着量纲走的那几个一律不染色，也不摆档位词', () => {
    const wrapper = cardsOf([
      { key: 'mae', value: 2.6 },
      { key: 'rmse', value: 3.4 },
      { key: 'max_error', value: 12 },
      { key: 'residual_std', value: 1.2 },
    ])

    expect(wrapper.findAllComponents(DtTag)).toHaveLength(0)
    expect(wrapper.findAllComponents(DtCard)).toHaveLength(4)
  })

  /** 验证列名空间下与指标同名的项不触发评级标签。 */
  it('置换重要性那一档一律不查阈值表：某一列恰好叫 r2 也不许被染色', () => {
    const wrapper = cardsOf([{ key: 'r2', value: 0.95 }], 'column')

    expect(wrapper.findAllComponents(DtTag)).toHaveLength(0)
    expect(wrapper.find('.dt-ml-stats__name').text()).toContain('r2')
  })
})

/** 验证指标名称、小数位数与单位格式化。 */
describe('读数', () => {
  /** 验证回归指标的名称、单位及三位小数显示。 */
  it('指标名称与单位匹配，R² 和误差保留三位小数', () => {
    const wrapper = cardsOf(REGRESSION)
    const names = wrapper.findAll('.dt-ml-stats__name').map((one) => one.text())
    const reads = wrapper
      .findAllComponents(DtDigits)
      .map((one) => one.props('value'))

    expect(names.map((one) => one.split(' ')[0])).toEqual([
      'R²',
      'RMSE',
      'MAE',
      'MAPE',
    ])
    expect(reads).toEqual(['0.931', '3.416', '2.600', '8.400'])
    expect(
      wrapper.findAll('.dt-ml-stats__unit').map((one) => one.text()),
    ).toEqual(['%'])
  })

  /** 验证传入预格式化文本时直接展示该文本。 */
  it('调用方给了排好版的读数就照它印，不再走 niceNumber', () => {
    const wrapper = cardsOf([
      { key: 'rows', value: 12480, label: '保留行数', text: '12,480 行' },
    ])

    expect(wrapper.findComponent(DtDigits).props('value')).toBe('12,480 行')
    expect(wrapper.find('.dt-ml-stats__name').text()).toBe('保留行数')
  })
})

/** 验证指标无定义值时的文案、说明展开与样式。 */
describe('无定义', () => {
  const NONE: StatItem[] = [
    {
      key: 'mape',
      value: null,
      hint: '真值里有 0，除以它算不出百分比，这几行整条剔掉后就一行都不剩了',
    },
  ]

  /** 验证空值展示为无定义文案。 */
  it('值算不出来时写「无定义」，不写 0', () => {
    const wrapper = cardsOf(NONE)

    expect(wrapper.findComponent(DtDigits).props('value')).toBe('无定义')
    expect(wrapper.find('.dt-ml-stats__value--none').exists()).toBe(true)
  })

  /** 验证无定义项直接展开口径说明而非折叠到提示图标。 */
  it('无定义时那条口径说明自动摊在卡片上，不藏进小问号', () => {
    const wrapper = cardsOf(NONE)

    expect(wrapper.find('.dt-ml-stats__why').text()).toBe(
      '真值里有 0，除以它算不出百分比，' + '这几行整条剔掉后就一行都不剩了',
    )
    expect(wrapper.findComponent(DtHelpTip).exists()).toBe(false)
  })

  /** 验证无定义项不渲染评级标签。 */
  it('无定义不染色：染成红色会被读成「算出来了，而且很差」', () => {
    expect(cardsOf(NONE).findAllComponents(DtTag)).toHaveLength(0)
  })

  /** 验证无定义项不显示单位。 */
  it('无定义不带单位：「无定义 %」读不出来是什么', () => {
    expect(cardsOf(NONE).find('.dt-ml-stats__unit').exists()).toBe(false)
  })

  /** 验证存在数值时口径说明收纳进提示图标。 */
  it('有数时口径说明收进小问号', () => {
    const wrapper = cardsOf([{ key: 'mae', value: 2.6 }])

    expect(wrapper.findComponent(DtHelpTip).props('text')).toBe(
      '平均绝对误差，单位与预测目标相同',
    )
    expect(wrapper.find('.dt-ml-stats__why').exists()).toBe(false)
  })
})

/** 验证空数据、全空、全零、截断与异常名称的退化展示。 */
describe('退化', () => {
  /** 验证指标列表为空时不渲染卡片容器。 */
  it('一项都没有时整块不摆，不摆一排空卡', () => {
    expect(cardsOf([]).find('.dt-ml-stats').exists()).toBe(false)
  })

  /** 验证仅有一项指标时正常渲染单张卡片。 */
  it('只有一项时照样摆，网格自己撑开', () => {
    expect(
      cardsOf([{ key: 'r2', value: 0.9 }]).findAllComponents(DtCard),
    ).toHaveLength(1)
  })

  /** 验证全部指标为空值时均显示无定义。 */
  it('全是 null 时每一张都写无定义，一个 0 都不补', () => {
    const wrapper = cardsOf([
      { key: 'r2', value: null },
      { key: 'mae', value: null },
    ])

    expect(
      wrapper.findAllComponents(DtDigits).map((one) => one.props('value')),
    ).toEqual(['无定义', '无定义'])
  })

  /** 验证数值为零时正常显示零而非无定义。 */
  it('全是 0 时照实印 0，不当成无定义', () => {
    const wrapper = cardsOf([{ key: 'residual_mean', value: 0 }])

    expect(wrapper.findComponent(DtDigits).props('value')).toBe('0.000')
    expect(wrapper.find('.dt-ml-stats__value--none').exists()).toBe(false)
  })

  /** 验证超出上限时仅渲染前上限张卡片并提示总数。 */
  it('超过 8 张时只摆前 8 张并说清一共几项', () => {
    const many: StatItem[] = Array.from({ length: 11 }, (_, at) => ({
      key: `列${at}`,
      value: at,
    }))
    const wrapper = cardsOf(many, 'column')

    expect(wrapper.findAllComponents(DtCard)).toHaveLength(MAX_STAT_CARDS)
    expect(wrapper.find('.dt-ml-stats__more').text()).toBe(
      '共 11 项，仅显示前 8 项',
    )
  })

  /** 验证未超出上限时不显示截断提示行。 */
  it('没截断时不摆那一行', () => {
    expect(cardsOf(REGRESSION).find('.dt-ml-stats__more').exists()).toBe(false)
  })

  /** 验证未知指标键原样展示且不附带评级标签。 */
  it('认不出来的指标名原样印，且不给它一个没根据的颜色', () => {
    const wrapper = cardsOf([{ key: 'weird_score', value: 1.5 }])

    expect(wrapper.find('.dt-ml-stats__name').text()).toContain('weird_score')
    expect(wrapper.findAllComponents(DtTag)).toHaveLength(0)
  })

  /** 验证超长指标名称完整展示。 */
  it('极长的指标名照印全名，卡片自己换行不撑破网格', () => {
    const long = '这是一个特别长的中文指标名长到必须换行才摆得下的那一种'
    const wrapper = cardsOf([{ key: 'r2', value: 0.9, label: long }])

    expect(wrapper.find('.dt-ml-stats__name').text()).toContain(long)
  })
})
