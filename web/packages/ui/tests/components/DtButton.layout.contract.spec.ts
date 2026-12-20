/** @fileoverview DtButton 尺寸高度、按压反馈与禁用态样式契约测试。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileString } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// DtButton 组件文件路径
const COMPONENT = join(
  process.cwd(),
  'packages',
  'ui',
  'src',
  'components',
  'DtButton',
  'DtButton.vue',
)
const SOURCE = readFileSync(COMPONENT, 'utf8') // 组件源码文本
// 提取出的 scoped SCSS 片段
const STYLE = /<style scoped lang="scss">([\s\S]*?)<\/style>/.exec(SOURCE)?.[1]
if (!STYLE) throw new Error('DtButton 的 scoped SCSS 块没了')
const CSS = compileString(STYLE, { url: pathToFileURL(COMPONENT) }).css // 编译后的 CSS 文本

/**
 * 提取指定 CSS 选择器的声明块内容。
 * @param selector 目标 CSS 选择器
 */
function ruleBody(selector: string): string {
  const start = CSS.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`${selector} 这条规则没了`)
  const open = CSS.indexOf('{', start + selector.length)
  let depth = 1
  for (let index = open + 1; index < CSS.length; index += 1) {
    const character = CSS[index]
    if (character === '{') depth += 1
    if (character !== '}') continue
    depth -= 1
    if (depth === 0) return CSS.slice(open + 1, index)
  }
  throw new Error(`${selector} 的声明块没有闭合`)
}

/** 验证按钮各尺寸档位的高度与最小高度约束。 */
describe('DtButton 高度尺寸契约', () => {
  /** 验证 sm、md、lg 档位使用对应尺寸变量约束高度与最小高度。 */
  it.each(['sm', 'md', 'lg'] as const)(
    '%s 用对应尺寸变量同时约束高度与最小高度',
    (size) => {
      const body = ruleBody(`.dt-btn--${size}`)

      expect(body).toMatch(
        new RegExp(`(^|\\s)height:\\s*var\\(--ctl-h-${size}\\);`),
      )
      expect(body).toMatch(
        new RegExp(`(^|\\s)min-height:\\s*var\\(--ctl-h-${size}\\);`),
      )
    },
  )

  /** 验证 xs 档位的高度与最小高度固定为 20px。 */
  it('xs 的高度与最小高度都固定为 20px', () => {
    const body = ruleBody('.dt-btn--xs')

    expect(body).toMatch(/(^|\s)height:\s*20px;/)
    expect(body).toMatch(/(^|\s)min-height:\s*20px;/)
  })
})

/** 验证按钮按压反馈不改变点击区域边界。 */
describe('DtButton 按压反馈', () => {
  /** 验证按压态不施加位移或缩放变换。 */
  it('按住滚动区底部的分页按钮时保持点击区域的边界', () => {
    const body = ruleBody('.dt-btn:active:not(:disabled)')

    expect(body).not.toMatch(
      /(?:^|\s)(?:transform|translate|scale):\s*(?!none\b)\S/,
    )
  })
})

/** 验证实心按钮禁用态的视觉样式契约。 */
describe('DtButton 实心档的禁用态', () => {
  /** 验证禁用实心按钮使用中性底色、禁用文字色并移除阴影。 */
  it('换成中性底、去掉辉光', () => {
    const body = ruleBody('.dt-btn--solid:disabled:not([aria-busy=true])')

    expect(body).toMatch(/background:\s*rgba\(var\(--neutral-fg-rgb\)/)
    expect(body).toMatch(/color:\s*var\(--text-disabled\);/)
    expect(body).toMatch(/box-shadow:\s*none;/)
  })
})
