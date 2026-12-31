/** @fileoverview 验证散点图组件的参考几何、序列区分、图例、采样提示及空态渲染。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ScatterPlot from '@/pages/Modeling/Canvas/components/ScatterPlot.vue'

// 示例散点坐标集合
const PAIRS: [number, number][] = [
  [0, 0.2],
  [5, 4.4],
  [10, 9.6],
]

/**
 * 构造单条预测值散点序列。
 * @param points 坐标点列表
 */
function series(points: readonly (readonly [number, number])[] = PAIRS) {
  return [{ name: '预测值', points }]
}

/** 散点图组件渲染与提示文案契约。 */
describe('散点元件', () => {
  /** 验证空序列展示空态提示而不渲染图形。 */
  it('一路点都没有时照实说一句，不画一张空框', () => {
    const wrapper = mount(ScatterPlot, { props: { series: [] } })

    expect(wrapper.find('.dt-ml-scatter__blank').text()).toBe(
      '当前步骤暂无可展示的散点数据',
    )
    expect(wrapper.find('svg').exists()).toBe(false)
  })

  /** 验证标题、坐标轴名称及点数摘要均正常展示。 */
  it('标题与两条轴名都摆出来，图下那行结论也在', () => {
    const wrapper = mount(ScatterPlot, {
      props: {
        series: series(),
        caption: '真值对预测值',
        xLabel: '真值',
        yLabel: '预测值',
      },
    })

    expect(wrapper.find('figcaption').text()).toBe('真值对预测值')
    expect(wrapper.find('.dt-ml-scatter__axis-name').text()).toBe('真值')
    expect(wrapper.find('.dt-ml-scatter__yaxis-name').text()).toBe('预测值')
    expect(wrapper.find('.dt-ml-scatter__summary').text()).toContain(
      '共 3 个点',
    )
  })

  /** 验证 pairs 模式绘制理想对角线而 series 模式不绘制。 */
  it('pairs 态画一条理想对角线，series 态不画', () => {
    const paired = mount(ScatterPlot, { props: { series: series() } })
    const timed = mount(ScatterPlot, {
      props: { series: series(), mode: 'series' },
    })

    expect(paired.find('.dt-ml-scatter__ideal').exists()).toBe(true)
    expect(timed.find('.dt-ml-scatter__ideal').exists()).toBe(false)
  })

  /** 验证 residual 模式自动绘制零残差参考线及标签。 */
  it('residual 态自带一条零残差线，标签写着取值', () => {
    const wrapper = mount(ScatterPlot, {
      props: { series: series(), mode: 'residual' },
    })

    const rule = wrapper.find('.dt-ml-scatter__rule--reference')
    expect(rule.exists()).toBe(true)
    expect(wrapper.find('.dt-ml-scatter__rules text').text()).toBe('零残差 0')
  })

  /** 验证阈值线与参考线使用不同线型样式区分。 */
  it('阈值线与参考线用两种线型，不靠颜色一个人扛', () => {
    const wrapper = mount(ScatterPlot, {
      props: {
        series: series(),
        mode: 'series',
        rules: [{ at: 5, label: '八成', intent: 'threshold' }],
      },
    })

    expect(wrapper.find('.dt-ml-scatter__rule--threshold').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-scatter__rule--reference').exists()).toBe(false)
  })

  /** 验证越界参考线转为图下文字提示而非越框绘制。 */
  it('落在数据之外的参考线改成图下一行字，不画到框外去', () => {
    const wrapper = mount(ScatterPlot, {
      props: {
        series: series(),
        mode: 'series',
        rules: [{ at: 800, label: '八成', intent: 'threshold' }],
      },
    })

    expect(wrapper.find('.dt-ml-scatter__rule--threshold').exists()).toBe(false)
    expect(wrapper.text()).toContain('八成 800 落在这段数据的范围之外')
  })

  /** 验证参考带宽区域同时渲染底色矩形与文字标签。 */
  it('±σ 带画成一层底 + 一个文字标签', () => {
    const wrapper = mount(ScatterPlot, {
      props: {
        series: series(),
        mode: 'residual',
        band: { low: -1, high: 1, label: '±1σ' },
      },
    })

    expect(wrapper.find('.dt-ml-scatter__band rect').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-scatter__band text').text()).toBe('±1σ')
  })

  /** 验证对比前序列采用专属样式并同时展示图例。 */
  it('「之前」那一路走 before 档，图例跟着一起摆', () => {
    const wrapper = mount(ScatterPlot, {
      props: {
        mode: 'series',
        series: [
          { name: '原始', points: PAIRS, isBefore: true, draw: 'dots' },
          { name: '聚合后', points: PAIRS },
        ],
      },
    })

    expect(wrapper.find('.dt-ml-scatter__dots--before').exists()).toBe(true)
    expect(wrapper.find('.dt-ml-scatter__line--t0').exists()).toBe(true)
    expect(wrapper.findAll('.dt-ml-scatter__legend li')).toHaveLength(2)
  })

  /** 验证多条序列的图例色块携带不同标记形状。 */
  it('图例的色块带上各自的标记形状，色档不是唯一区分', () => {
    const wrapper = mount(ScatterPlot, {
      props: {
        mode: 'series',
        series: [
          { name: '甲', points: PAIRS },
          { name: '乙', points: PAIRS },
        ],
      },
    })

    const swatches = wrapper.findAll('.dt-ml-scatter__swatch')
    expect(swatches[0]?.classes()).toContain('dt-ml-scatter__swatch--circle')
    expect(swatches[1]?.classes()).toContain('dt-ml-scatter__swatch--square')
  })

  /** 验证单条序列不展示图例。 */
  it('只有一路时不摆图例', () => {
    const wrapper = mount(ScatterPlot, { props: { series: series() } })

    expect(wrapper.find('.dt-ml-scatter__legend').exists()).toBe(false)
  })

  /** 验证点数超上限时说明采用等距抽样方式。 */
  it('超上限时图下写清是等距抽的，不是只画最早那一段', () => {
    const many: [number, number][] = Array.from({ length: 700 }, (_, at) => [
      at,
      at,
    ])
    const wrapper = mount(ScatterPlot, {
      props: { series: [{ name: '残差', points: many }], mode: 'series' },
    })

    expect(wrapper.text()).toContain('等距抽取 500 个')
    expect(wrapper.text()).toContain('共 700 个数据点')
  })

  /** 验证上游截断提示与补充说明各自独立展示。 */
  it('后端削过的点与自己抽的点分两行说，不合并成一句', () => {
    const wrapper = mount(ScatterPlot, {
      props: { series: series(), isTruncated: true, note: '这 200 行来自摘要' },
    })

    expect(wrapper.text()).toContain('点太多，后端只带回来其中一部分')
    expect(wrapper.text()).toContain('这 200 行来自摘要')
  })
})
