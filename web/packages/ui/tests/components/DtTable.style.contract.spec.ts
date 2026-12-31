/** @fileoverview 验证数据表格组件的单行省略样式与固定单元格不透明底色契约。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileString } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// 表格组件文件路径
const COMPONENT = join(
  process.cwd(),
  'packages',
  'ui',
  'src',
  'components',
  'DtTable',
  'DtTable.vue',
)
const SOURCE = readFileSync(COMPONENT, 'utf8') // 组件源码文本
// 提取的组件样式源码
const STYLE = /<style scoped lang="scss">([\s\S]*?)<\/style>/.exec(SOURCE)?.[1]
if (!STYLE) throw new Error('DtTable 的 scoped SCSS 块没了')
// 编译后的组件样式表
const CSS = compileString(STYLE, { url: pathToFileURL(COMPONENT) }).css

/**
 * 提取指定选择器对应的样式声明块。
 * @param selector 目标样式选择器。
 */
function ruleBody(selector: string): string {
  const alone = CSS.indexOf(`${selector} {`)
  const start = alone >= 0 ? alone : CSS.indexOf(`${selector},`)
  if (start < 0) return ''
  const open = CSS.indexOf('{', start)
  return CSS.slice(open + 1, CSS.indexOf('}', open))
}

/**
 * 提取指定选择器的背景声明值。
 * @param selector 目标样式选择器。
 */
function backgroundOf(selector: string): string {
  return /background:\s*([^;]+);/.exec(ruleBody(selector))?.[1] ?? ''
}

/** 校验表格单元格单行省略、宽度限制与标题分隔样式。 */
describe('DtTable 单行显示', () => {
  /** 验证表头与单元格启用单行省略。 */
  it.each(['.dt-table th', '.dt-table td'])(
    '%s 过长时省略且不串列',
    (selector) => {
      const body = ruleBody(selector)
      expect(body).toContain('white-space: nowrap')
      expect(body).toContain('overflow: hidden')
      expect(body).toContain('text-overflow: ellipsis')
    },
  )

  /** 验证自动布局限制列宽并启用容器内横向滚动。 */
  it('只在自动布局限制内容宽度，列数过多时在表内横向滚动', () => {
    expect(ruleBody('.dt-table:not(.is-fixed) :is(th, td)')).toContain(
      'max-width:',
    )
    expect(ruleBody('.dt-table__scroll')).toContain('overflow-x: auto')
  })

  /** 验证表格标题具有独立内边距与底部分隔线。 */
  it('表格标题带独立内边距与底部分隔线，嵌进卡片外框不贴边', () => {
    const caption = ruleBody('.dt-table__caption')
    expect(caption).toContain('padding: 8px 12px')
    expect(caption).toContain('border-bottom: 1px solid var(--border-subtle)')
  })
})

/** 校验表格表头与固定列单元格的不透明背景契约。 */
describe('DtTable 贴边单元格底色', () => {
  /** 验证表头与固定首列使用不透明基础底色。 */
  it.each(['.dt-table th', '.dt-table td.is-sticky-start'])(
    '%s 垫着不透明的页面底色',
    (selector) => {
      expect(backgroundOf(selector)).toMatch(/var\(--surface-base\)\s*$/)
    },
  )

  /** 验证横向可滚动状态下固定首末列显示边缘阴影提示。 */
  it('横向溢出时固定列提供边缘阴影提示', () => {
    expect(
      ruleBody('.dt-table__scroll.is-scrolled-end .is-sticky-end'),
    ).toContain('box-shadow:')
    expect(
      ruleBody('.dt-table__scroll.is-scrolled-start .is-sticky-start'),
    ).toContain('box-shadow:')
  })
})
