/**
 * @fileoverview 验证舞台宿主盒显式尺寸声明、子元素绝对定位布局及容器尺寸测量方式契约。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const RENDER = join(process.cwd(), 'packages', 'twin2d', 'src', 'render') // twin2d 渲染目录
const SCSS = join(RENDER, 'twin2d.scss') // twin2d 主样式文件
const STAGE = join(RENDER, 'Twin2dStage.vue') // 舞台组件源码路径
const SPRITE = join(RENDER, 'Twin2dIconSprite.vue') // 图标雪碧图组件源码路径
const HOST_SELECTOR = '.t2-stage' // 舞台宿主盒 CSS 选择器

/**
 * 提取样式文本中指定选择器规则的大括号内容。
 * @param css 完整样式文本
 * @param selector 目标 CSS 选择器
 */
function ruleBody(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`)
  if (at < 0) throw new Error(`${selector} 这条规则没了`)
  const open = css.indexOf('{', at)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

/** 验证舞台宿主盒尺寸与子元素定位 CSS 契约。 */
describe('舞台宿主盒', () => {
  /** 验证舞台宿主规则同时显式声明宽度与高度。 */
  it('宽高两条都写在规则里，不靠内容把盒撑开', () => {
    const body = ruleBody(readFileSync(SCSS, 'utf8'), HOST_SELECTOR)

    expect(body).toMatch(/(^|\s)width:\s*\S+/)
    expect(body).toMatch(/(^|\s)height:\s*\S+/)
  })

  /** 验证舞台视口与空态子元素均为绝对定位。 */
  it('孩子全是绝对定位，所以撑不起这只盒', () => {
    const css = readFileSync(SCSS, 'utf8')

    for (const selector of ['.t2-stage__viewport', '.t2-stage__empty']) {
      expect(ruleBody(css, selector)).toContain('position: absolute')
    }
  })

  /** 验证图标雪碧图宿主组件自身声明绝对定位且全局样式表不含冗余规则。 */
  it('sprite 宿主按它真正渲染的那个类守绝对定位，全局样式里不留死规则', () => {
    const source = readFileSync(SPRITE, 'utf8')
    const [, rendered = ''] = /<div class="([\w-]+)"/.exec(source) ?? []

    expect(rendered).not.toBe('')
    expect(ruleBody(source, `.${rendered}`)).toContain('position: absolute')
    expect(readFileSync(SCSS, 'utf8')).not.toContain('.t2-sprite')
  })
})

/** 验证舞台组件尺寸测量方式契约。 */
describe('量宿主的取法', () => {
  /** 验证舞台组件使用布局宽高属性且不调用 getBoundingClientRect。 */
  it('量的是排版盒，不碰 getBoundingClientRect', () => {
    const source = readFileSync(STAGE, 'utf8')
    const calls = source
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('*'))
      .filter((line) => line.includes('getBoundingClientRect'))

    expect(calls).toEqual([])
    expect(source).toContain('offsetWidth')
    expect(source).toContain('offsetHeight')
  })
})
