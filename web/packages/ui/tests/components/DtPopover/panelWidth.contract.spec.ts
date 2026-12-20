/** @fileoverview DtPopover 浮层面板宽度与最大宽度样式声明的契约测试。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileString } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// DtPopover 组件文件路径
const COMPONENT = join(
  process.cwd(),
  'packages',
  'ui',
  'src',
  'components',
  'DtPopover',
  'DtPopover.vue',
)
const SOURCE = readFileSync(COMPONENT, 'utf8') // 组件源码文本
// 提取出的 scoped SCSS 样式文本
const STYLE = /<style scoped lang="scss">([\s\S]*?)<\/style>/.exec(SOURCE)?.[1]
if (!STYLE) throw new Error('DtPopover 的 scoped SCSS 块没了')
// 编译后的 CSS 样式文本
const CSS = compileString(STYLE, { url: pathToFileURL(COMPONENT) }).css

/**
 * 提取指定选择器对应的 CSS 声明块内容。
 * @param selector 目标 CSS 选择器
 */
function ruleBody(selector: string): string {
  const start = CSS.indexOf(`${selector} {`)
  if (start < 0) return ''
  const open = CSS.indexOf('{', start)
  return CSS.slice(open + 1, CSS.indexOf('}', open))
}

/** 验证 DtPopover 面板的宽度及最大宽度样式声明。 */
describe('DtPopover 面板宽度', () => {
  /** 验证面板宽度按内容自适应。 */
  it('按内容取宽，不随摆放位置收缩', () => {
    expect(ruleBody('.dt-popover__panel')).toMatch(/width:\s*max-content/)
  })

  /** 验证面板最大宽度受视口留白与固定上限约束。 */
  it('上限同时夹住 22rem 与视口两侧留白', () => {
    expect(ruleBody('.dt-popover__panel')).toMatch(
      /max-width:\s*min\(22rem,\s*100vw - 16px\)/,
    )
  })
})
