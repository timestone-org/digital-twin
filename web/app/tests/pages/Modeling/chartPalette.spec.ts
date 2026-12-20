/** @fileoverview 建模图元件的配色对比度、系列色区分度、重叠辨识与矩阵格线测试。 */
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import HistogramChart from '@/pages/Modeling/Canvas/components/HistogramChart.vue'
import MatrixTable from '@/pages/Modeling/Canvas/components/MatrixTable.vue'
import TimelineBand from '@/pages/Modeling/Canvas/components/TimelineBand.vue'

// 包含参考几何的图元件名称列表
const PARTS = [
  'BarList',
  'HistogramChart',
  'MatrixTable',
  'ScatterPlot',
  'TimelineBand',
] as const

/**
 * 读取指定图元件源码并剥离注释。
 * @param part 图元件名称
 */
function codeOf(part: string): string {
  const text = readFileSync(
    join(process.cwd(), `app/src/pages/Modeling/Canvas/components/${part}.vue`),
    'utf8',
  )
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

/**
 * 将连续空白折叠为单个空格便于整段比对。
 * @param text 原始源码文本
 */
function flat(text: string): string {
  return text.replace(/\s+/g, ' ')
}

/** 验证参考几何的笔色与对比度口径。 */
describe('参考几何的笔色', () => {
  /** 验证各图元件不再使用低对比度边框色。 */
  it.each(PARTS)('%s 一处都不再用 --border-strong', (part) => {
    expect(codeOf(part)).not.toContain('--border-strong')
  })

  /** 验证散点图的理想对角线与零残差线使用高对比度文字色。 */
  it('散点的理想对角线与零残差线走高对比度文字色', () => {
    const code = flat(codeOf('ScatterPlot'))

    expect(code).toContain('&__ideal { stroke: var(--text-secondary);')
    expect(code).toContain('&--reference { stroke: var(--text-secondary); }')
  })

  /** 验证直方图正态参考曲线使用高对比度文字色。 */
  it('直方的正态参考曲线也走同一档', () => {
    expect(flat(codeOf('HistogramChart'))).toContain(
      '&__curve { fill: none; stroke: var(--text-secondary);',
    )
  })

  /** 验证横条图零线为高对比度实线。 */
  it('横条的零线是实线且走同一档', () => {
    expect(flat(codeOf('BarList'))).toContain(
      '&__rule--zero { border-left-style: solid; border-left-color: var(--text-secondary); }',
    )
  })

  /** 验证各图元件坐标轴使用次要文字色。 */
  it.each(['ScatterPlot', 'HistogramChart', 'TimelineBand'] as const)(
    '%s 的坐标轴走正文可读的次要文字色',
    (part) => {
      expect(flat(codeOf(part))).toContain(
        '&__axis { stroke: var(--text-disabled); }',
      )
    },
  )
})

/** 验证阈值线与软界标记不再使用警示色。 */
describe('阈值线不再走警示色', () => {
  /** 验证散点图阈值线使用高对比度虚线。 */
  it('散点的阈值线换成更粗更疏的文字色虚线', () => {
    const code = flat(codeOf('ScatterPlot'))

    expect(code).toContain(
      '&--threshold { stroke: var(--text-secondary); stroke-width: 1.8; stroke-dasharray: 8 4; }',
    )
  })

  /** 验证横条图阈值线与引线使用高对比度文字色。 */
  it('横条的阈值线与它的引线都换成更粗一档的文字色', () => {
    const code = flat(codeOf('BarList'))

    expect(code).toContain(
      '&__mark--threshold::after { border-left-width: 2px; border-left-color: var(--text-secondary); }',
    )
    expect(code).toContain(
      '&__rule--threshold { border-left-width: 2px; border-left-color: var(--text-secondary); }',
    )
  })

  /** 验证直方图软界标记使用高对比度虚线且硬界保留危险色。 */
  it('直方的软界标记同样不再走警示色，硬界才留危险色', () => {
    const code = flat(codeOf('HistogramChart'))

    expect(code).toContain(
      '&--warning { stroke: var(--text-secondary); stroke-width: 1.8; stroke-dasharray: 8 4; }',
    )
    expect(code).toContain('&--danger { stroke: var(--state-danger);')
  })
})

/** 验证系列色第二档具备足够色相区分度。 */
describe('系列色的第二档不许再是成功色', () => {
  /** 验证散点图各系列颜色分配顺序。 */
  it('散点的 t1 是警示色，t2 才是危险色、t3 才是成功色', () => {
    const code = flat(codeOf('ScatterPlot'))

    expect(code).toContain('&--t1 { fill: rgba(var(--state-warning-rgb), 0.7)')
    expect(code).toContain('&--t2 { fill: rgba(var(--state-danger-rgb), 0.7)')
    expect(code).toContain('&--t3 { fill: rgba(var(--state-success-rgb), 0.7)')
    expect(code).not.toContain('&--t1 { fill: rgba(var(--state-success-rgb)')
  })

  /** 验证时间带次色使用警示色而非成功色。 */
  it('时间带的次色也跟着换，图例那块色块同步', () => {
    const code = flat(codeOf('TimelineBand'))

    expect(code).toContain(
      '&--secondary { fill: rgba(var(--state-warning-rgb), 0.65); }',
    )
    expect(code).not.toContain('rgba(var(--state-success-rgb)')
  })
})

/** 验证重叠时间段的视觉辨识特征。 */
describe('两段叠在一行时看得出是两段', () => {
  const OVERLAP = [
    {
      name: '切分',
      segments: [
        { since: 0, until: 60, label: '训练', tone: 'primary' as const },
        { since: 40, until: 100, label: '测试', tone: 'secondary' as const },
      ],
    },
  ]

  /** 验证次色段上下内缩以露出主色段边界。 */
  it('次色那一段上下各缩一圈，主色从缝里露出来', () => {
    const wrapper = mount(TimelineBand, {
      props: { rows: OVERLAP, scale: 'index' },
    })
    const bars = wrapper.findAll(
      '.dt-ml-band__bar--primary, .dt-ml-band__bar--secondary',
    )
    const main = bars.find((bar) => bar.classes('dt-ml-band__bar--primary'))
    const second = bars.find((bar) => bar.classes('dt-ml-band__bar--secondary'))

    expect(Number(second?.attributes('y'))).toBeGreaterThan(
      Number(main?.attributes('y')),
    )
    expect(Number(second?.attributes('height'))).toBeLessThan(
      Number(main?.attributes('height')),
    )
  })

  /** 验证主次色段均绘制中性描边以区分重叠边缘。 */
  it('两档都描一圈中性边，重叠处两条边都在', () => {
    expect(flat(codeOf('TimelineBand'))).toContain(
      '&--primary, &--secondary { stroke: rgba(var(--neutral-fg-rgb), 0.5); stroke-width: 0.6; }',
    )
  })
})

/** 验证拥挤标记线隐藏标签后的替代提示。 */
describe('标签被挤掉的那条线', () => {
  const BINS = [{ low: 0, high: 100, count: 10 }]
  const LOW = { at: 50, label: '下界', intent: 'danger' as const }
  const CROWDED = {
    bins: BINS,
    marks: [
      LOW,
      { at: 51, label: '均值', intent: 'info' as const },
      { at: 52, label: '上界', intent: 'danger' as const },
    ],
  }

  /** 验证被挤掉标签的标记线改为点线并附带悬停说明。 */
  it('换成点线，并把名字挂在线上供悬停读出', () => {
    const wrapper = mount(HistogramChart, { props: CROWDED })
    const unnamed = wrapper.findAll('.dt-ml-hist__mark.is-unnamed')

    expect(unnamed).toHaveLength(1)
    expect(unnamed[0]?.find('title').text()).toBe('上界 52')
  })

  /** 验证正常展示标签的标记线不会被标记为无名线。 */
  it('画得出标签的那几条不许被误判成无名线', () => {
    const wrapper = mount(HistogramChart, {
      props: { bins: BINS, marks: [LOW] },
    })

    expect(wrapper.findAll('.dt-ml-hist__mark.is-unnamed')).toHaveLength(0)
    expect(wrapper.find('.dt-ml-hist__mark title').text()).toBe('下界 50')
  })
})

/** 验证混淆矩阵的单元格格线与按列宽计算的整表宽度。 */
describe('混淆矩阵的格线与列宽', () => {
  const MATRIX = [
    [5, 3],
    [1, 9],
  ]

  /** 验证每个单元格右下角均绘制分隔格线。 */
  it('每格右下角各一道格线', () => {
    expect(flat(codeOf('MatrixTable'))).toContain(
      'box-shadow: inset -1px 0 0 rgba(var(--neutral-fg-rgb), 0.35), inset 0 -1px 0 rgba(var(--neutral-fg-rgb), 0.35);',
    )
  })

  /** 验证矩阵总宽随列数变化并同步应用于表格样式。 */
  it('整张表按列宽之和定宽，列数变了跟着变', () => {
    const two = mount(MatrixTable, {
      props: { labels: ['A', 'B'], matrix: MATRIX },
    })
    const three = mount(MatrixTable, {
      props: {
        labels: ['A', 'B', 'C'],
        matrix: [
          [5, 3, 0],
          [1, 9, 2],
          [0, 1, 7],
        ],
      },
    })

    expect(two.find('.dt-ml-matrix__board').attributes('style')).toContain(
      '--matrix-width: 29.5rem',
    )
    expect(three.find('.dt-ml-matrix__board').attributes('style')).toContain(
      '--matrix-width: 35rem',
    )
    expect(flat(codeOf('MatrixTable'))).toContain(
      ':deep(table.dt-table) { width: var(--matrix-width); }',
    )
    expect(codeOf('MatrixTable')).not.toContain('max-width: 8rem;\n    padding')
  })
})
