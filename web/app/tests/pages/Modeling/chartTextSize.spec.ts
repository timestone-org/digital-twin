/** @fileoverview 建模图元件刻度字在屏幕上的最小可读字号与栅格列宽下限测试。 */
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import BarList from '@/pages/Modeling/Canvas/components/BarList.vue'
import LoadingsGrid from '@/pages/Modeling/Canvas/components/LoadingsGrid.vue'
import { histogramGeometry } from '@/pages/Modeling/Canvas/scripts/histogramGeometry'
import { scatterGeometry } from '@/pages/Modeling/Canvas/scripts/scatterGeometry'
import { loadingsView } from '@/pages/Modeling/Canvas/scripts/structureParts'
import { timelineGeometry } from '@/pages/Modeling/Canvas/scripts/timelineGeometry'

// 图元件源码目录
const DIR = join(
  process.cwd(),
  'app',
  'src',
  'pages',
  'Modeling',
  'Canvas',
  'components',
)

const MIN_SCREEN_PX = 13 // 屏上刻度字最小字号（像素）
const ROOT_PX = 16 // 根字号基准（像素）
const CHART_REM = 44 // 标准图元件宽度（rem）
const CHART_PX = CHART_REM * ROOT_PX // 标准图元件宽度（像素）

// 各处摆图栅格的选择器定位清单
const LANES: readonly { file: string; at: string; what: string }[] = [
  { file: 'ReportBlocks', at: "&__lane[data-lane='aux']", what: '辅图格' },
  { file: 'BinsBlock', at: '&__grid', what: '逐列分布' },
  { file: 'StructureBlock', at: '&__panels', what: '模型结构' },
  { file: 'RegressionMetricsView', at: '&__aux', what: '回归辅图' },
]

const DENSITY_UNITS = 360 // 铺图宽度密度基准单位数

// 标准图栅格列轨道模板
const TRACKS = `repeat(auto-fit, minmax(min(${CHART_REM}rem, 100%), ${CHART_REM}rem))`

// 剥离样式注释的匹配规则
const COMMENTS = [/\/\*[\s\S]*?\*\//g, /(^|[^:])\/\/[^\n]*/g]

/**
 * 读取并剥离指定组件的 scoped 样式块。
 * @param name 组件名称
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
 * 提取指定选择器后第一条匹配属性的声明值。
 * @param style 样式文本
 * @param at 选择器片段
 * @param key CSS 属性名
 */
function declarationOf(style: string, at: string, key: string): string {
  const seat = style.indexOf(at)
  if (seat < 0) return ''
  const found = new RegExp(`(?<![-\\w])${key}\\s*:\\s*([^;]+)`).exec(
    style.slice(seat),
  )
  return found?.[1]?.trim() ?? ''
}

/**
 * 读取指定图元件中文本样式的像素字号。
 * @param name 组件名称
 */
function textSizeOf(name: string): number {
  const found = /\btext\s*\{[^}]*font-size:\s*([\d.]+)px/.exec(styleOf(name))
  expect(found?.[1], `${name} 的 text 得有 px 字号`).toBeTruthy()
  return Number(found?.[1] ?? 0)
}

/**
 * 解析 viewBox 中的画幅横向单位数。
 * @param viewBox SVG viewBox 字符串
 */
function unitsOf(viewBox: string): number {
  return Number(viewBox.split(' ')[2])
}

/**
 * 根据画幅与渲染宽度换算屏上实际字号。
 * @param size 用户单位下的字号
 * @param units 画幅横向单位数
 * @param width 实际渲染宽度
 */
function screenSizeOf(size: number, units: number, width: number): number {
  return (size * width) / units
}

// 散点图测试序列数据
const SERIES = [{ name: '一路', points: [[0, 0] as const, [3, 4] as const] }]
// 直方图测试分箱数据
const BINS = [
  { low: 0, high: 1, count: 3 },
  { low: 1, high: 2, count: 7 },
]
// 时间带测试行数据
const ROWS = [
  {
    name: '实际覆盖',
    segments: [
      { since: 0, until: 10, label: '有数', tone: 'primary' as const },
    ],
  },
]

// 固定画幅图元件及其横向单位数清单
const FIXED: readonly { name: string; units: number }[] = [
  {
    name: 'ScatterPlot',
    units: unitsOf(
      scatterGeometry({
        mode: 'pairs',
        series: SERIES,
        rules: [],
        band: null,
        diagonal: false,
      }).viewBox,
    ),
  },
  {
    name: 'HistogramChart',
    units: unitsOf(
      histogramGeometry({
        bins: BINS,
        marks: [],
        offAxis: null,
        curve: null,
        droppedLabel: '丢弃',
      }).viewBox,
    ),
  },
  {
    name: 'TimelineBand',
    units: unitsOf(
      timelineGeometry({ scale: 'time', rows: ROWS, span: null }).viewBox,
    ),
  },
]

/** 验证各摆图栅格保持与图元件同档的列宽下限。 */
describe('摆图那一格的列宽下限与图同档', () => {
  /** 验证各栅格列宽下限达到标准图档宽度。 */
  it.each(LANES)('$what 的列宽下限是一张图那一档', ({ file, at }) => {
    expect(declarationOf(styleOf(file), at, 'grid-template-columns')).toBe(
      TRACKS,
    )
  })

  /** 验证各栅格未将图元件上限压缩至标准档以下。 */
  it.each(LANES)('$what 不把图的上限压到一档以下', ({ file, at }) => {
    const knob = declarationOf(styleOf(file), at, '--dt-ml-chart-max')

    expect(['', '100%']).toContain(knob)
  })
})

/** 验证各图元件刻度字在屏上达到最小可读像素值。 */
describe('刻度字在屏上不小于十三像素', () => {
  /** 验证固定画幅图元件刻度字达到最小可读字号。 */
  it.each(FIXED)('$name 摆进一格里的刻度字够大', ({ name, units }) => {
    const screen = screenSizeOf(textSizeOf(name), units, CHART_PX)

    expect(screen).toBeGreaterThanOrEqual(MIN_SCREEN_PX)
  })

  /** 验证载荷格宽度按单位密度计算而非随容器铺满。 */
  it('载荷格的宽度按每单位固定铺，不跟着容器铺满', () => {
    expect(declarationOf(styleOf('LoadingsGrid'), 'svg', 'width')).toBe(
      `calc(var(--dt-ml-loadings-units, ${DENSITY_UNITS}) * ${CHART_REM}rem / ${DENSITY_UNITS})`,
    )
  })

  /** 验证不同列数的载荷格保持一致的可读刻度字号。 */
  it.each([3, 20])('载荷格 %i 列时刻度字一样大', (columns) => {
    const view = loadingsView({
      loadings: [Array.from({ length: columns }, () => 0.5)],
      loading_rows: ['pc1'],
      loading_columns: Array.from({ length: columns }, (_, seat) => `c${seat}`),
    })
    const wrapper = mount(LoadingsGrid, { props: { view } })
    const units = unitsOf(view.viewBox)
    const perUnit = CHART_PX / DENSITY_UNITS

    expect(wrapper.find('svg').attributes('style')).toContain(
      `--dt-ml-loadings-units: ${units}`,
    )
    expect(
      screenSizeOf(textSizeOf('LoadingsGrid'), units, units * perUnit),
    ).toBeGreaterThanOrEqual(MIN_SCREEN_PX)
  })

  /** 验证横条图不依赖 SVG 画幅缩放。 */
  it('横条那一族的字不吃 viewBox 的缩放', () => {
    const wrapper = mount(BarList, {
      props: { items: [{ name: '甲', value: 1 }] },
    })

    expect(wrapper.find('svg').exists()).toBe(false)
  })
})
