/** @fileoverview 三个图元件的宽度上限约束与容器适配测试。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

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

// 待校验的图元件名称列表
const CHARTS = ['HistogramChart', 'ScatterPlot', 'TimelineBand']

// 区域覆盖图元件最大宽度的样式变量名
const KNOB = '--dt-ml-chart-max'

// 剥离样式注释的匹配规则
const COMMENTS = [/\/\*[\s\S]*?\*\//g, /(^|[^:])\/\/[^\n]*/g]

/**
 * 读取并剥离指定图元件的 scoped 样式文本。
 * @param name 图元件名称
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

/** 验证图元件宽度上限由外部样式变量控制。 */
describe('图元件的宽度不焊死', () => {
  /** 验证各图元件的最大宽度均使用可覆盖变量。 */
  it.each(CHARTS)('%s 的每条 max-width 都走可覆盖的那个变量', (name) => {
    const declarations = [...styleOf(name).matchAll(/max-width\s*:\s*([^;]+)/g)]

    expect(declarations.length).toBeGreaterThan(0)
    for (const [, value] of declarations) {
      expect(value?.trim()).toMatch(new RegExp(`^var\\(\\s*${KNOB}\\s*,`))
    }
  })

  /** 验证各图元件的画布宽度随容器自适应且无固定上限。 */
  it.each(CHARTS)('%s 的 svg 只写 width，宽度跟着容器走', (name) => {
    const svg = /\bsvg\s*\{([^}]*)\}/.exec(styleOf(name))

    expect(svg?.[1]).toContain('width: 100%')
    expect(svg?.[1]).not.toContain('max-width')
  })
})
