/** @fileoverview 混淆矩阵组件的数值呈现、边栏汇总、视觉多重编码与退化边界验证。 */
import { DtTooltip } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import MatrixTable from '@/pages/Modeling/Canvas/components/MatrixTable.vue'

// 混淆矩阵组件源码文本，用于静态样式契约校验
const SOURCE = readFileSync(
  join(
    process.cwd(),
    'app/src/pages/Modeling/Canvas/components/MatrixTable.vue',
  ),
  'utf8',
)

// 不对称二分类混淆矩阵夹具
const ASYMMETRIC = [
  [5, 3],
  [1, 9],
]

// 错格计数悬殊的三分类混淆矩阵夹具
const LOPSIDED = [
  [90, 1, 0],
  [0, 50, 500],
  [0, 0, 100],
]

/**
 * 提取矩阵主体各单元格的文本列表。
 * @param wrapper 已挂载的混淆矩阵组件
 */
function heatTexts(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper
    .findAll('.dt-ml-matrix__cell--hit, .dt-ml-matrix__cell--miss')
    .map((cell) => cell.text())
}

/**
 * 读取指定文本单元格的透明度样式值，未着色时返回 0。
 * @param wrapper 已挂载的混淆矩阵组件
 * @param text 目标单元格文本
 */
function alphaOf(wrapper: ReturnType<typeof mount>, text: string): number {
  const cell = wrapper
    .findAll('.dt-ml-matrix__cell--hit, .dt-ml-matrix__cell--miss')
    .find((one) => one.text() === text)
  const found = /--cell-alpha:\s*([\d.]+)/.exec(cell?.attributes('style') ?? '')
  return Number(found?.[1] ?? 0)
}

/**
 * 提取全部已着色错格的透明度值并按升序排列。
 * @param wrapper 已挂载的混淆矩阵组件
 */
function missAlphas(wrapper: ReturnType<typeof mount>): number[] {
  return wrapper
    .findAll('.dt-ml-matrix__cell--miss')
    .map((cell) => {
      const found = /--cell-alpha:\s*([\d.]+)/.exec(
        cell.attributes('style') ?? '',
      )
      return Number(found?.[1] ?? 0)
    })
    .filter((alpha) => alpha > 0)
    .sort((left, right) => left - right)
}

/** 验证混淆矩阵的单元格数值、行列边栏、表头、提示与图下结论。 */
describe('矩阵画出来的内容', () => {
  /** 验证矩阵各单元格均展示对应计数文本。 */
  it('每一格的计数都是页面上的文字', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['0', '1'], matrix: ASYMMETRIC },
    })

    expect(heatTexts(wrapper)).toEqual(['5', '3', '1', '9'])
  })

  /** 验证右侧边栏显示各类别的召回率与支持度。 */
  it('右侧边栏挂每类的召回率与支持度', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['0', '1'], matrix: ASYMMETRIC },
    })
    const text = wrapper.text()

    expect(text).toContain('召回率')
    expect(text).toContain('支持度')
    expect(text).toContain('0.625')
    expect(text).toContain('0.9')
  })

  /** 验证底部边栏显示精确率、预测样本数与总体准确率，比率不转为百分数。 */
  it('底部边栏挂每类的精确率与判成的行数，右下角是总数与准确率', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['0', '1'], matrix: ASYMMETRIC },
    })
    const text = wrapper.text()

    expect(text).toContain('精确率')
    expect(text).toContain('0.8333')
    expect(text).toContain('0.75')
    expect(text).not.toContain('%')
    expect(text).toContain('预测样本数')
    expect(text).toContain('共 18 个样本，正确分类 14 个，准确率 0.7778')
  })

  /** 验证表格基于共享表格组件渲染并列出全部类别表头。 */
  it('表头是列出来的类目，走 DtTable 而不是手写表格', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['低', '高'], matrix: ASYMMETRIC },
    })

    expect(wrapper.findAll('th').map((head) => head.text())).toEqual([
      '实际＼预测',
      '低',
      '高',
      '召回率',
      '支持度',
    ])
    expect(SOURCE).toContain('<DtTable')
    expect(wrapper.find('.dt-table').exists()).toBe(true)
  })

  /** 验证超长行头类名通过悬停提示提供完整文本。 */
  it('行头的全名挂在 DtTooltip 上，长类名截断是版式的事', () => {
    const long = '1#冷冻水泵出口温度异常偏高的那一类样本'
    const wrapper = mount(MatrixTable, {
      props: { labels: [long, 'b'], matrix: ASYMMETRIC },
    })

    expect(wrapper.find('.dt-ml-matrix__text').text()).toBe(long)
    expect(wrapper.findComponent(DtTooltip).props('content')).toContain(long)
  })

  /** 验证图下摘要结论与标题为直接可见文本。 */
  it('图下那行结论是可见文字，不是只挂在提示里', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['0', '1'], matrix: ASYMMETRIC, caption: '测试段' },
    })

    expect(wrapper.find('.dt-ml-matrix__sum').text()).toContain('准确率')
    expect(wrapper.find('.dt-ml-matrix__caption').text()).toBe('测试段')
  })

  /** 验证每个单元格均提供实际与预测类别的说明属性。 */
  it('每一格都挂着「真实什么判成什么」的说明', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['0', '1'], matrix: ASYMMETRIC },
    })
    const first = wrapper.find('.dt-ml-matrix__cell--miss')

    expect(first.attributes('title')).toBe(
      '实际为「0」、预测为「1」的样本共 3 个，占该实际类别的 0.375',
    )
  })
})

/** 验证混淆矩阵的斜纹、字重、对比度、色阶区分与布局样式契约。 */
describe('颜色不作唯一编码', () => {
  /** 验证错格附加斜纹编码且命中格使用加粗字重。 */
  it('判错的格子除了颜色还有斜纹，判对的加粗', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['0', '1'], matrix: ASYMMETRIC },
    })

    expect(wrapper.findAll('.is-striped')).toHaveLength(2)
    expect(SOURCE).toContain('repeating-linear-gradient')
    expect(SOURCE).toContain('font-weight: 600')
  })

  /** 验证计数为零的单元格不着色且不叠加斜纹。 */
  it('计数为 0 的格子不上色也不加斜纹', () => {
    const wrapper = mount(MatrixTable, {
      props: {
        labels: ['0', '1'],
        matrix: [
          [6, 0],
          [4, 0],
        ],
      },
    })
    const blanks = wrapper
      .findAll('.dt-ml-matrix__cell--hit, .dt-ml-matrix__cell--miss')
      .filter((cell) => cell.text() === '0')

    expect(blanks).toHaveLength(2)
    expect(wrapper.findAll('.is-striped')).toHaveLength(1)
    expect(blanks.every((cell) => cell.attributes('style') === undefined)).toBe(
      true,
    )
  })

  /** 验证对角命中格透明度随对应类别召回率变化。 */
  it('对角格的深浅就是这一类的召回率', () => {
    const wrapper = mount(MatrixTable, {
      props: {
        labels: ['0', '1'],
        matrix: [
          [3, 1],
          [50, 950],
        ],
      },
    })
    const alphas = wrapper
      .findAll('.dt-ml-matrix__cell--hit, .dt-ml-matrix__cell--miss')
      .map((cell) => cell.attributes('style') ?? '')

    expect(alphas[0]).toContain('--cell-alpha: 0.57')
    expect(alphas[3]).toContain('--cell-alpha: 0.69')
  })

  /** 验证深色命中格切换强调底前景文字色，浅色格保持默认文字色。 */
  it('深底上的字换成压在实心底上的深墨色，浅底上不换', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['A', 'B', 'C'], matrix: LOPSIDED },
    })
    const deepTexts = wrapper.findAll('.is-deep').map((cell) => cell.text())

    expect(deepTexts).toEqual(['90', '100'])
    expect(SOURCE).toContain('var(--text-on-emphasis)')
  })

  /** 验证错格最大与最小透明度间具有足够明度区分度。 */
  it('错格里最深的一格与最浅的一格必须拉得开', () => {
    const wrapper = mount(MatrixTable, {
      props: {
        labels: ['A', 'B', 'C'],
        matrix: [
          [500, 1, 4],
          [50, 400, 2],
          [3, 1, 300],
        ],
      },
    })
    const alphas = missAlphas(wrapper)
    const shallow = alphas[0] ?? 0
    const deepest = alphas[alphas.length - 1] ?? 0

    expect(alphas).toHaveLength(6)
    expect(deepest - shallow).toBeGreaterThan(0.35)
  })

  /** 验证错格着色按全局错格尺度区分低频与高频错误。 */
  it('只错了 1 行的格子不许画得和错了 500 行的一样重', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['A', 'B', 'C'], matrix: LOPSIDED },
    })
    const one = alphaOf(wrapper, '1')
    const many = alphaOf(wrapper, '500')

    expect(one).toBeGreaterThan(0)
    expect(one).toBeLessThan(0.2)
    expect(many).toBeGreaterThan(0.55)
    expect(many - one).toBeGreaterThan(0.4)
  })

  /** 验证错格透明度上限受可读性约束且不切换为强调深墨前景。 */
  it('判错格的上限卡在白字还有 4.5:1 的那一档，且从不换深墨色', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['A', 'B', 'C'], matrix: LOPSIDED },
    })

    expect(alphaOf(wrapper, '500')).toBeCloseTo(0.7, 5)
    expect(alphaOf(wrapper, '100')).toBeGreaterThan(alphaOf(wrapper, '500'))
    expect(wrapper.findAll('.dt-ml-matrix__cell--miss.is-deep')).toHaveLength(0)
    expect(SOURCE).toContain('color: var(--text-primary)')
  })

  /** 验证图例说明错格色阶对应的最大样本数刻度。 */
  it('图例把错格那把尺子的刻度写出来，「越深」才有口径', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['A', 'B', 'C'], matrix: LOPSIDED },
    })

    expect(wrapper.find('.dt-ml-matrix__keys').text()).toContain(
      '单个单元格最多为 500 个样本',
    )
  })

  /** 验证无错格时图例提示分类无误且不出现斜纹。 */
  it('一格都没判错时，图例照实说没有错格', () => {
    const wrapper = mount(MatrixTable, {
      props: {
        labels: ['0', '1'],
        matrix: [
          [6, 0],
          [0, 4],
        ],
      },
    })

    expect(wrapper.find('.dt-ml-matrix__keys').text()).toContain('本次分类无误')
    expect(wrapper.findAll('.is-striped')).toHaveLength(0)
  })

  /** 验证命中与错格采用成功与危险两类对比语义色令牌。 */
  it('判对与判错用的是两个色相拉得开的令牌', () => {
    expect(SOURCE).toContain('--cell-hue: var(--state-success)')
    expect(SOURCE).toContain('--cell-hue: var(--state-danger)')
  })

  /** 验证热力单元格基于不透明基础底色进行混色。 */
  it('热力格坐在一层不透明实底上，不直接叠在会动的画布上', () => {
    expect(SOURCE).toContain('background: var(--surface-base)')
    expect(SOURCE).toContain('color-mix(')
  })

  /** 验证单元格样式定义满高撑开规则以避免高度塌陷。 */
  it('格子撑满整行，空格子不会缩成半截色块', () => {
    expect(SOURCE).toContain('height: 1px')
    expect(SOURCE).toContain('height: 100%')
  })
})

/** 验证矩阵在极小、上限、超限、空态、全零与维度不匹配时的表现。 */
describe('退化的那些档', () => {
  /** 验证单类别矩阵正常渲染并计算准确率。 */
  it('1×1 也画得出来', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['1'], matrix: [[7]] },
    })

    expect(heatTexts(wrapper)).toEqual(['7'])
    expect(wrapper.text()).toContain('共 7 个样本，正确分类 7 个，准确率 1')
  })

  /** 验证 20 类上限矩阵完整渲染全部单元格与表头。 */
  it('20×20 的上限照画', () => {
    const labels = Array.from({ length: 20 }, (_, seat) => String(seat))
    const wrapper = mount(MatrixTable, {
      props: {
        labels,
        matrix: labels.map((_, row) =>
          labels.map((__, column) => (row === column ? 2 : 1)),
        ),
      },
    })

    expect(heatTexts(wrapper)).toHaveLength(400)
    expect(wrapper.findAll('th')).toHaveLength(23)
  })

  /** 验证超过 20 类上限时不渲染矩阵表格并展示超限说明。 */
  it('类别超过上限时不硬画，照实说画不下', () => {
    const labels = Array.from({ length: 21 }, (_, seat) => String(seat))
    const wrapper = mount(MatrixTable, {
      props: {
        labels,
        matrix: labels.map((_, row) =>
          labels.map((__, column) => (row === column ? 2 : 1)),
        ),
      },
    })

    expect(wrapper.find('.dt-table').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-matrix__note').text()).toBe(
      '类别数为 21，超过 20 类的显示上限，无法绘制混淆矩阵。',
    )
    expect(wrapper.text()).toContain('准确率')
  })

  /** 验证空类别列表渲染自定义空态文案。 */
  it('一个类目都没有时给一句空态，不是一片空白', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: [], matrix: [], emptyText: '这一步不是分类评估' },
    })

    expect(wrapper.text()).toContain('这一步不是分类评估')
    expect(wrapper.find('.dt-table').exists()).toBe(false)
  })

  /** 验证全零矩阵保留单元格并说明准确率无定义。 */
  it('全零矩阵：格子画得出来，准确率照实说无定义', () => {
    const wrapper = mount(MatrixTable, {
      props: {
        labels: ['0', '1'],
        matrix: [
          [0, 0],
          [0, 0],
        ],
      },
    })

    expect(heatTexts(wrapper)).toEqual(['0', '0', '0', '0'])
    expect(wrapper.text()).toContain('测试集为空，准确率无定义。')
    expect(wrapper.text()).toContain('—')
  })

  /** 验证无实际样本的类别其召回率显示破折号而非零。 */
  it('只有一类真实出现过：那一类的召回率无定义而不是 0', () => {
    const wrapper = mount(MatrixTable, {
      props: {
        labels: ['0', '1'],
        matrix: [
          [6, 4],
          [0, 0],
        ],
      },
    })
    const recalls = wrapper
      .findAll('.dt-ml-matrix__cell--edge')
      .map((cell) => cell.text())

    expect(recalls).toContain('—')
    expect(wrapper.text()).toContain('共 10 个样本，正确分类 6 个，准确率 0.6')
  })

  /** 验证标签数量与矩阵维度不一致时提示错误且不渲染表格。 */
  it('维度对不上时不画格子，把话说清楚', () => {
    const wrapper = mount(MatrixTable, {
      props: { labels: ['0', '1', '2'], matrix: ASYMMETRIC },
    })

    expect(wrapper.find('.dt-table').exists()).toBe(false)
    expect(wrapper.find('.dt-ml-matrix__note').text()).toContain('数量不一致')
  })

  /** 验证行头样式包含最大宽度限制与省略号截断规则。 */
  it('类名极长时行头截断的口径是 8rem', () => {
    expect(SOURCE).toContain('max-width: 8rem')
    expect(SOURCE).toContain('text-overflow: ellipsis')
  })
})
