/** @fileoverview 验证回归评估主辅图分区与分类评估右缘对齐布局契约。 */
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import ResultView from '@/pages/Modeling/Canvas/components/ResultView.vue'
import ScatterPlot from '@/pages/Modeling/Canvas/components/ScatterPlot.vue'

// 画布组件源码目录
const DIR = join(
  process.cwd(),
  'app',
  'src',
  'pages',
  'Modeling',
  'Canvas',
  'components',
)

const KNOB = '--dt-ml-chart-max' // 图表最大宽度自定义属性名

// 样式注释匹配模式列表
const COMMENTS = [/\/\*[\s\S]*?\*\//g, /(^|[^:])\/\/[^\n]*/g]

/**
 * 读取指定组件的样式区块源码并去除注释。
 * @param name 组件文件名（不含扩展名）
 */
function styleOf(name: string): string {
  const source = readFileSync(join(DIR, `${name}.vue`), 'utf8')
  const block = /<style scoped lang="scss">([\s\S]*?)<\/style>/.exec(source)
  expect(block?.[1], `${name} 得有 scoped SCSS 块`).toBeTruthy()
  return COMMENTS.reduce(
    (out, pattern) =>
      out.replace(pattern, (_hit: string, head: unknown) =>
        typeof head === 'string' ? head : ' ',
      ),
    block?.[1] ?? '',
  )
}

/**
 * 提取指定选择器块内的图表最大宽度取值。
 * @param style 去除注释后的样式文本
 * @param selector 目标 CSS 选择器文本
 */
function knobOf(style: string, selector: string): string {
  const block = new RegExp(`${selector}\\s*\\{([^}]*)\\}`).exec(style)
  const found = new RegExp(`${KNOB}\\s*:\\s*([^;]+)`).exec(block?.[1] ?? '')
  return found?.[1]?.trim() ?? ''
}

/**
 * 将指标载荷包装为端口字典结构。
 * @param body 评估指标载荷主体
 */
function payloadOf(body: Record<string, unknown>): Record<string, unknown> {
  return { metrics: { kind: 'metrics', ...body } }
}

// 回归评估示例载荷
const REGRESSION = payloadOf({
  task: 'regression',
  metrics: { r2: 0.87, residual_mean: 0.1, residual_std: 1.8 },
  pairs: [
    [1, 1.2],
    [2, 1.9],
    [3, 3.4],
  ],
  residual_bins: [
    [-1, 0, 2],
    [0, 1, 1],
  ],
})

/** 回归评估视图的主体图与辅图分区契约。 */
describe('回归这一屏分主体图与辅图', () => {
  /** 验证主体区仅展示残差对预测值散点图。 */
  it('主体区摆的是残差对预测值那张，且只有它一张', () => {
    const wrapper = mount(ResultView, { props: { payload: REGRESSION } })
    const lead = wrapper.find('.dt-ml-regress__lead')

    expect(lead.findAll('figcaption')).toHaveLength(1)
    expect(lead.findComponent(ScatterPlot).props('mode')).toBe('residual')
    expect(lead.findComponent(ScatterPlot).props('caption')).toContain(
      '纵轴为残差',
    )
  })

  /** 验证真值预测散点图与残差直方图归入辅图区。 */
  it('另外两张都在辅图那一格里', () => {
    const wrapper = mount(ResultView, { props: { payload: REGRESSION } })
    const aux = wrapper
      .findAll('.dt-ml-regress__aux figcaption')
      .map((one) => one.text())

    expect(aux).toHaveLength(2)
    expect(aux[0]).toContain('纵轴为预测值')
    expect(aux[1]).toContain('残差分布')
  })

  /** 验证主体区与辅图区作为独立容器存在。 */
  it('两个区各自是一块，图不再被同一排挤扁', () => {
    const wrapper = mount(ResultView, { props: { payload: REGRESSION } })

    expect(wrapper.findAll('.dt-ml-regress__lead')).toHaveLength(1)
    expect(wrapper.findAll('.dt-ml-regress__aux')).toHaveLength(1)
  })

  /** 验证缺少散点数据时不渲染主体区容器。 */
  it('没有散点时主体区整个不摆，不留一道空缝', () => {
    const wrapper = mount(ResultView, {
      props: {
        payload: payloadOf({
          task: 'regression',
          metrics: { r2: 0.5 },
          residual_bins: [[0, 1, 3]],
        }),
      },
    })

    expect(wrapper.find('.dt-ml-regress__lead').exists()).toBe(false)
    expect(wrapper.findAll('.dt-ml-regress__aux figcaption')).toHaveLength(1)
  })

  /** 验证主体区与辅图区各自设定不同的宽度上限。 */
  it('两档上限由这两个区各自给，且不是同一档', () => {
    const style = styleOf('RegressionMetricsView')
    const lead = knobOf(style, '&__lead')
    const aux = knobOf(style, '&__aux')

    expect(lead).toContain('44rem')
    expect(aux).not.toBe('')
    expect(aux).not.toBe(lead)
  })
})

/** 分类评估视图的对齐布局契约。 */
describe('分类这一屏三块共用一条右缘', () => {
  const CLASSIFY = payloadOf({
    task: 'classification',
    metrics: { accuracy: 0.9 },
    labels: ['A', 'B'],
    matrix: [
      [9, 1],
      [2, 8],
    ],
  })

  /** 验证矩阵、占比条与逐类明细位于同一对齐容器内。 */
  it('矩阵、占比条、逐类总账摞在同一块里', () => {
    const wrapper = mount(ResultView, { props: { payload: CLASSIFY } })
    const stack = wrapper.find('.dt-ml-clf__stack')

    expect(stack.find('.dt-ml-matrix__board').exists()).toBe(true)
    expect(stack.find('.dt-ml-bars__rows').exists()).toBe(true)
    expect(stack.find('.dt-ml-clf__ledger').exists()).toBe(true)
  })

  /** 验证对齐容器宽度贴合内容且不超过父级上限。 */
  it('那一块的宽度跟着矩阵走，不铺满整屏', () => {
    const style = styleOf('ClassificationMetricsView')
    const block = /&__stack\s*\{([^}]*)\}/.exec(style)

    expect(block?.[1]).toContain('width: fit-content')
    expect(block?.[1]).toContain('max-width: 100%')
  })

  /** 验证告警与说明文本位于对齐容器之外。 */
  it('告警与那行小字摆在这一块外面', () => {
    const wrapper = mount(ResultView, { props: { payload: CLASSIFY } })
    const stack = wrapper.find('.dt-ml-clf__stack')

    expect(stack.find('.dt-ml-clf__note').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-clf__note').exists()).toBe(true)
  })
})
