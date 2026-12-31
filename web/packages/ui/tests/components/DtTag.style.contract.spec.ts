/** @fileoverview 验证标签组件行高足以容纳下划线与下行字符的样式契约。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileString } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// 标签组件文件路径
const COMPONENT = join(
  process.cwd(),
  'packages',
  'ui',
  'src',
  'components',
  'DtTag',
  'DtTag.vue',
)
const SOURCE = readFileSync(COMPONENT, 'utf8') // 组件源码文本
// 提取的组件样式源码
const STYLE = /<style scoped lang="scss">([\s\S]*?)<\/style>/.exec(SOURCE)?.[1]
if (!STYLE) throw new Error('DtTag 的 scoped SCSS 块没了')
// 编译后的组件样式表
const CSS = compileString(STYLE, { url: pathToFileURL(COMPONENT) }).css

/**
 * 提取指定选择器对应的样式声明块。
 * @param selector 目标样式选择器。
 */
function ruleBody(selector: string): string {
  const start = CSS.indexOf(`${selector} {`)
  if (start < 0) return ''
  const open = CSS.indexOf('{', start)
  return CSS.slice(open + 1, CSS.indexOf('}', open))
}

/** 校验标签组件行高样式契约。 */
describe('DtTag 行高', () => {
  /** 验证标签无单位行高不低于 1.25。 */
  it('无单位行高至少 1.25 倍字号，裁切层里的下划线与下行字母不被切掉', () => {
    const found = /line-height:\s*([\d.]+)\s*;/.exec(ruleBody('.dt-tag'))
    expect(Number(found?.[1] ?? Number.NaN)).toBeGreaterThanOrEqual(1.25)
  })
})
