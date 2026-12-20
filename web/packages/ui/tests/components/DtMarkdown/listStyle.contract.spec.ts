/** @fileoverview DtMarkdown 有序与无序列表标记样式契约测试。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileString } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// DtMarkdown 组件源码路径
const COMPONENT = join(
  process.cwd(),
  'packages',
  'ui',
  'src',
  'components',
  'DtMarkdown',
  'DtMarkdown.vue',
)
const SOURCE = readFileSync(COMPONENT, 'utf8') // 组件源码内容
const STYLE = /<style scoped lang="scss">([\s\S]*?)<\/style>/.exec(SOURCE)?.[1] // 组件局部 SCSS 内容
if (!STYLE) throw new Error('DtMarkdown 的 scoped SCSS 块没了')
const CSS = compileString(STYLE, { url: pathToFileURL(COMPONENT) }).css // 编译后的 CSS 文本

/**
 * 提取指定 CSS 选择器的声明体。
 * @param selector 目标 CSS 选择器
 */
function ruleBody(selector: string): string {
  const start = CSS.indexOf(`${selector} {`)
  if (start < 0) return ''
  const open = CSS.indexOf('{', start)
  return CSS.slice(open + 1, CSS.indexOf('}', open))
}

/** 验证有序与无序列表均显式声明列表标记样式。 */
describe('DtMarkdown 列表标记', () => {
  /** 验证有序列表声明十进制序号样式。 */
  it('有序列表显式给出十进制序号', () => {
    expect(ruleBody('ol.md__list')).toMatch(/list-style-type:\s*decimal/)
  })

  /** 验证无序列表声明圆点标记样式。 */
  it('无序列表显式给出圆点', () => {
    expect(ruleBody('ul.md__list')).toMatch(/list-style-type:\s*disc/)
  })
})
