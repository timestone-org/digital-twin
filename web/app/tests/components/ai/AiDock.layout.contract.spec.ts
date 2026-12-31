/**
 * @fileoverview 助手入口与展开面板布局契约测试：验证入口可视定位、面板锚定位置、默认形态与减弱动效规则。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileString } from 'sass-embedded'
import { describe, expect, it } from 'vitest'

// AiDock 组件文件路径
const COMPONENT = join(
  process.cwd(),
  'app',
  'src',
  'components',
  'ai',
  'AiDock.vue',
)
const SOURCE = readFileSync(COMPONENT, 'utf8') // AiDock 组件源码
// scoped SCSS 样式片段
const STYLE = /<style scoped lang="scss">([\s\S]*?)<\/style>/.exec(SOURCE)?.[1]
if (!STYLE) throw new Error('AiDock 的 scoped SCSS 块没了')
const CSS = compileString(STYLE, { url: pathToFileURL(COMPONENT) }).css // 编译后的 CSS

/**
 * 提取指定 CSS 选择器的声明块内容。
 * @param selector 目标选择器
 * @param source 待搜索的样式文本
 */
function ruleBody(selector: string, source = CSS): string {
  const start = source.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`${selector} 这条规则没了`)
  const open = source.indexOf('{', start + selector.length)
  let depth = 1
  for (let index = open + 1; index < source.length; index += 1) {
    const character = source[index]
    if (character === '{') depth += 1
    if (character !== '}') continue
    depth -= 1
    if (depth === 0) return source.slice(open + 1, index)
  }
  throw new Error(`${selector} 的声明块没有闭合`)
}

/** 验证 AiDock 顶栏入口与展开面板的布局规则。 */
describe('AiDock 顶栏布局契约', () => {
  /** 验证入口完整留在可视区内且独立挂载时固定于右上角。 */
  it('入口不再向视口外平移裁切，脱离外壳时也完整留在右上角可视区内', () => {
    expect(CSS).not.toContain('translateX(calc(100% - 54px))')
    const standalone = ruleBody('.ai-dock__call.is-standalone')
    expect(standalone).toMatch(/^\s*position:\s*fixed;$/m)
    expect(standalone).toMatch(/^\s*top:\s*1rem;$/m)
    expect(standalone).toMatch(/^\s*right:\s*1rem;$/m)
  })

  /** 验证展开面板锚定在顶栏右下方。 */
  it('展开面板锚定在顶栏右下方，不遮挡页面底部分页与操作栏', () => {
    const dock = ruleBody('.ai-dock')
    expect(dock).toMatch(/^\s*position:\s*fixed;$/m)
    expect(dock).toMatch(/^\s*top:\s*4\.5rem;$/m)
    expect(dock).toMatch(/^\s*right:\s*1rem;$/m)

    const panel = ruleBody('.ai-dock__panel')
    expect(panel).toMatch(/^\s*transform-origin:\s*top right;$/m)
  })

  /** 验证入口默认显示圆形图标并在有文案时自适应展宽。 */
  it('入口默认仅显示圆形图标并使用语义表面变量，有状态文案时再展开宽度', () => {
    const call = ruleBody('.ai-dock__call')
    expect(call).toMatch(/^\s*width:\s*var\(--ctl-h-sm\);$/m)
    expect(call).toMatch(/^\s*height:\s*var\(--ctl-h-sm\);$/m)
    expect(call).toMatch(/^\s*padding:\s*0;$/m)
    expect(call).toMatch(/^\s*background:\s*var\(--surface-raised\);$/m)

    const withCaption = ruleBody('.ai-dock__call.has-caption')
    expect(withCaption).toMatch(/^\s*width:\s*auto;$/m)
  })

  /** 验证减弱动效偏好下关闭过渡与入场动画。 */
  it('减弱动效时关掉按钮过渡与面板入场动画', () => {
    const reducedMotionMedia = ruleBody(
      '@media (prefers-reduced-motion: reduce)',
    )

    expect(reducedMotionMedia).toMatch(
      /\.ai-dock__call,\s*\.ai-dock__panel\s*{\s*transition:\s*none;/,
    )
    expect(reducedMotionMedia).toMatch(
      /\n\s*\.ai-dock__panel\s*{\s*animation:\s*none;/,
    )
  })
})
