/**
 * @fileoverview 横条图组件的可见文案、几何位置、参考线标注、图例与非颜色编码契约测试。
 */
import { DtTooltip } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import BarList from '@/pages/Modeling/Canvas/components/BarList.vue'
import type { BarListItem } from '@/pages/Modeling/Canvas/scripts/barList'

const LONG_NAME = '1#冷冻水泵出口温度与回水温度的差值折算后的读数' // 超长名称测试样例

// 组件样式源码（用于校验非颜色视觉编码）
const SOURCE = readFileSync(
  join(process.cwd(), 'app/src/pages/Modeling/Canvas/components/BarList.vue'),
  'utf8',
)

/**
 * 提取所有横条元素的内联样式字符串。
 * @param wrapper 横条图组件包装器
 */
function styles(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper
    .findAll('.dt-ml-bars__piece')
    .map((piece) => piece.attributes('style') ?? '')
}

/** 横条图可见文本、提示与截断说明测试组。 */
describe('横条的可见文字', () => {
  /** 验证空数据时展示指定的空态文案且不渲染条目。 */
  it('一项都没有时给一句空态，不是一片空白', () => {
    const wrapper = mount(BarList, {
      props: { items: [], emptyText: '这一步没有列可以排' },
    })

    expect(wrapper.text()).toContain('这一步没有列可以排')
    expect(wrapper.findAll('.dt-ml-bars__row')).toHaveLength(0)
  })

  /** 验证条目名称、数值与单位均作为可见文本渲染。 */
  it('名称与读数都是页面上的文字', () => {
    const wrapper = mount(BarList, {
      props: { items: [{ name: '温度', value: 3 }], unit: '℃' },
    })

    expect(wrapper.text()).toContain('温度')
    expect(wrapper.text()).toContain('3 ℃')
  })

  /** 验证长名称通过提示组件提供完整文本。 */
  it('长名字截断靠版式，全名挂在 DtTooltip 上', () => {
    const wrapper = mount(BarList, {
      props: { items: [{ name: LONG_NAME, value: 1 }] },
    })

    expect(wrapper.findComponent(DtTooltip).props('content')).toBe(LONG_NAME)
    expect(wrapper.find('.dt-ml-bars__name').text()).toBe(LONG_NAME)
  })

  /** 验证超出显示上限时展示已绘制项数与省略项数。 */
  it('截了多少项写在图下，不是默默少几行', () => {
    const many: BarListItem[] = Array.from({ length: 70 }, (_, seat) => ({
      name: `c${seat}`,
      value: seat + 1,
    }))
    const wrapper = mount(BarList, { props: { items: many } })

    expect(wrapper.text()).toContain('只画了前 60 项')
    expect(wrapper.text()).toContain('另有 10 项没画')
  })

  /** 验证未触发截断时不显示截断说明。 */
  it('没截断时不摆那句话', () => {
    const wrapper = mount(BarList, {
      props: { items: [{ name: 'a', value: 1 }] },
    })

    expect(wrapper.find('.dt-ml-bars__more').exists()).toBe(false)
  })

  /** 验证通过属性传入的结论文本正常渲染。 */
  it('结论那行字是可见文字，调用方给什么写什么', () => {
    const wrapper = mount(BarList, {
      props: { items: [{ name: 'a', value: 1 }], caption: '只有两列在起作用' },
    })

    expect(wrapper.find('.dt-ml-bars__caption').text()).toBe('只有两列在起作用')
  })

  /** 验证通过插槽传入的结论内容正常渲染。 */
  it('结论也能用插槽给', () => {
    const wrapper = mount(BarList, {
      props: { items: [{ name: 'a', value: 1 }] },
      slots: { caption: '丢了 33.2% 的行' },
    })

    expect(wrapper.find('.dt-ml-bars__caption').text()).toBe('丢了 33.2% 的行')
  })

  /** 验证未提供结论属性和插槽时不渲染结论区域。 */
  it('两样都没给就不摆那一行', () => {
    const wrapper = mount(BarList, {
      props: { items: [{ name: 'a', value: 1 }] },
    })

    expect(wrapper.find('.dt-ml-bars__caption').exists()).toBe(false)
  })
})

/** 横条几何宽度与参考线渲染测试组。 */
describe('条子的几何落到 style 上', () => {
  /** 验证全部数值为零时条宽为 0% 而非无效值。 */
  it('全零时宽度是 0%，不是除出来的 NaN', () => {
    const wrapper = mount(BarList, {
      props: {
        items: [
          { name: 'a', value: 0 },
          { name: 'b', value: 0 },
        ],
      },
    })

    expect(styles(wrapper)).toEqual([
      'left: 0%; width: 0%;',
      'left: 0%; width: 0%;',
    ])
  })

  /** 验证前后对比模式分别渲染上下两条及变更前标记。 */
  it('前后对比的两根条各占一条带', () => {
    const wrapper = mount(BarList, {
      props: {
        mode: 'pairs',
        items: [{ name: '空值率', before: 0.5, after: 0.25 }],
      },
    })

    expect(wrapper.findAll('.dt-ml-bars__piece--top')).toHaveLength(1)
    expect(wrapper.findAll('.dt-ml-bars__piece--bottom')).toHaveLength(1)
    expect(wrapper.findAll('.dt-ml-bars__piece--before')).toHaveLength(1)
  })

  /** 验证阈值线渲染在每一条数据轨道并展示标签文案。 */
  it('参考线与阈值线画在每一条轨道里', () => {
    const wrapper = mount(BarList, {
      props: {
        items: [
          { name: 'a', value: 1 },
          { name: 'b', value: 2 },
        ],
        threshold: { value: 3, label: '阈值 θ=3' },
      },
    })

    expect(wrapper.findAll('.dt-ml-bars__rule--threshold')).toHaveLength(2)
    expect(wrapper.text()).toContain('阈值 θ=3')
  })
})

/** 参考线与阈值线标签定位及错行布局测试组。 */
describe('竖线的名字站在线的正上方', () => {
  /**
   * 挂载带默认单条数据的横条图组件。
   * @param props 附加组件属性
   */
  function bars(props: Record<string, unknown>): ReturnType<typeof mount> {
    return mount(BarList, {
      props: { items: [{ name: 'a', value: 0.42 }], ...props },
    })
  }

  /** 验证竖线标签与标线对齐在同一百分比位置且不重复出现在图例中。 */
  it('名字与线落在同一个百分数上，且只写一遍', () => {
    const wrapper = bars({ threshold: { value: 0.21, label: '入选线 0.21' } })
    const mark = wrapper.find('.dt-ml-bars__mark')

    expect(mark.attributes('style')).toBe('left: 50%;')
    expect(wrapper.find('.dt-ml-bars__rule').attributes('style')).toBe(
      'left: 50%;',
    )
    expect(mark.text()).toBe('入选线 0.21')
    expect(wrapper.findAll('.dt-ml-bars__keys li')).toHaveLength(0)
  })

  /** 验证两条竖线距离过近时标签错开两行并增加标尺高度。 */
  it('挨得近的两条错开一行，那一栏跟着长高', () => {
    const wrapper = bars({
      reference: { value: 0.12, label: '平均分 0.12' },
      threshold: { value: 0.1, label: '入选线 0.1' },
    })

    expect(wrapper.find('.dt-ml-bars__ruler--tall').exists()).toBe(true)
    expect(wrapper.findAll('.dt-ml-bars__mark--row1')).toHaveLength(1)
  })

  /** 验证两条竖线距离充足时标签保持同行且不增加高度。 */
  it('离得远的两条不错行，那一栏也不加高', () => {
    const wrapper = bars({
      reference: { value: 0.1, label: '均值' },
      threshold: { value: 0.35, label: '阈值' },
    })

    expect(wrapper.find('.dt-ml-bars__ruler--tall').exists()).toBe(false)
    expect(wrapper.findAll('.dt-ml-bars__mark--row0')).toHaveLength(2)
  })

  /** 验证未配置参考线和阈值线时不渲染标尺栏。 */
  it('一条线都没配时不摆这一栏', () => {
    expect(bars({}).find('.dt-ml-bars__ruler').exists()).toBe(false)
  })

  /** 验证错行标签包含连接回轨道的引线样式。 */
  it('错行的名字有一条引线接回轨道', () => {
    expect(SOURCE).toMatch(/&__mark \{[\s\S]{0,400}&::after \{/)
    expect(SOURCE).toMatch(/&__mark--row1::after \{[\s\S]{0,120}height: 1.3rem/)
  })
})

/** 非颜色辅助编码与图例文案测试组。 */
describe('颜色不作唯一编码', () => {
  /** 验证堆叠模式图例逐项显示文字标签。 */
  it('图例逐档都带一行字，不是光给一块色', () => {
    const wrapper = mount(BarList, {
      props: {
        mode: 'stacked',
        items: [
          {
            name: '对齐',
            segments: [
              { label: '两边都有', value: 10 },
              { label: '左有右无', value: 5 },
            ],
          },
        ],
      },
    })

    const keys = wrapper.findAll('.dt-ml-bars__keys li')
    expect(keys.map((one) => one.text())).toEqual(['两边都有', '左有右无'])
    expect(wrapper.findAll('.dt-ml-bars__piece--dropped')).toHaveLength(1)
  })

  /** 验证丢弃状态除颜色外还具有斜纹图案编码。 */
  it('丢弃档除了警示色还有斜纹', () => {
    expect(SOURCE).toMatch(/--dropped[\s\S]{0,240}repeating-linear-gradient/)
  })

  /** 验证越界状态除颜色外还具有实线边框编码。 */
  it('越界档除了危险色还有一圈边框', () => {
    expect(SOURCE).toMatch(/--danger[\s\S]{0,120}border: 1px solid/)
  })

  /** 验证变更前条带采用虚线描边样式以区别于填充条。 */
  it('「之前」是空心描边、不给填充', () => {
    expect(SOURCE).toMatch(/--before[\s\S]{0,120}border: 1px dashed/)
  })
})

/** 长名称列宽约束与省略号样式规则测试组。 */
describe('长名字的截断口径', () => {
  /** 验证三列采用统一表格列宽约束以保证各行轨道对齐。 */
  it('名称列 12rem 封顶，且三列由整张表定宽', () => {
    expect(SOURCE).toMatch(
      /grid-template-columns: fit-content\(12rem\) minmax\(0, 1fr\) max-content/,
    )
  })

  /** 验证省略号样式作用于名称文字层以确保截断生效。 */
  it('省略号落在文字那一层，不是挂在 DtTooltip 根上', () => {
    expect(SOURCE).toMatch(/&__label \{[\s\S]{0,200}text-overflow: ellipsis/)
  })
})
