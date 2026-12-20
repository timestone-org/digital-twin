/** @fileoverview DtDataView 卡片抬头截断与焦点环留白样式契约测试。 */
import { join } from 'node:path'
import { compile } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// 卡片样式表文件路径
const SHEET = join(
  process.cwd(),
  'packages',
  'ui',
  'src',
  'components',
  'DtDataView',
  '_data-card.scss',
)

const css = compile(SHEET).css

/**
 * 提取指定 CSS 选择器的声明块内容。
 * @param selector 目标 CSS 选择器
 */
function ruleBody(selector: string): string {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) return ''
  const open = css.indexOf('{', start)
  return css.slice(open + 1, css.indexOf('}', open))
}

/** 验证卡片抬头区的宽度伸缩、裁剪与省略样式声明。 */
describe('DtDataCard 抬头', () => {
  /** 验证抬头区域占满剩余宽度且允许收缩至零。 */
  it('抬头区吃满操作按钮以外的宽度，且允许收窄到 0', () => {
    const body = ruleBody('.dt-data-view__card-head')
    expect(body).toMatch(/flex:\s*1 1 0/)
    expect(body).toMatch(/min-width:\s*0/)
  })

  /** 验证名称行超出宽度时隐藏溢出内容。 */
  it('名称行里不换行的内容就地裁掉，不压到右侧操作上', () => {
    const body = ruleBody('.dt-data-view__card-title')
    expect(body).toMatch(/overflow:\s*hidden/)
  })

  /** 验证名称行为焦点环预留外扩与内边距空间。 */
  it('名称行四周给焦点环留出 4px，裁切不切掉链接与按钮的焦点环', () => {
    const body = ruleBody('.dt-data-view__card-title')
    expect(body).toMatch(/margin:\s*-4px/)
    expect(body).toMatch(/padding:\s*4px/)
  })

  /** 验证副行文本超出宽度时单行省略显示。 */
  it('副行装不下时截成省略号，而不是撑宽抬头', () => {
    const body = ruleBody('.dt-data-view__card-meta')
    expect(body).toMatch(/white-space:\s*nowrap/)
    expect(body).toMatch(/overflow:\s*hidden/)
    expect(body).toMatch(/text-overflow:\s*ellipsis/)
  })
})
