/** @fileoverview 应用标志组件与静态图标文件的一致性契约测试。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const WORKSPACE = process.cwd() // 当前工作目录

// 标志组件源码
const COMPONENT = readFileSync(
  join(WORKSPACE, 'app/src/components/brand/AppLogo.vue'),
  'utf8',
)
const STATIC_FILE = readFileSync(join(WORKSPACE, 'app/public/logo.svg'), 'utf8') // 静态标志文件内容
const INDEX_HTML = readFileSync(join(WORKSPACE, 'app/index.html'), 'utf8') // 应用入口页面内容

/**
 * 提取文本中全部 path 元素的绘制路径序列。
 * @param source 源文件内容
 */
function pathData(source: string): string[] {
  return [...source.matchAll(/\sd="([^"]+)"/g)].map((match) => match[1] ?? '')
}

/**
 * 提取文本中全部 circle 元素的几何属性序列。
 * @param source 源文件内容
 */
function circleGeometry(source: string): string[] {
  return [...source.matchAll(/<circle\b([^>]*)>/g)].map((match) => {
    const attrs = match[1] ?? ''
    return ['cx', 'cy', 'r']
      .map((name) => new RegExp(`${name}="([^"]+)"`).exec(attrs)?.[1] ?? '')
      .join(',')
  })
}

/** 应用标志两份产物的一致性契约。 */
describe('标志的两份实现', () => {
  /** 验证组件与静态文件的路径几何完全一致。 */
  it('路径几何逐条一致', () => {
    expect(pathData(COMPONENT)).toEqual(pathData(STATIC_FILE))
    expect(pathData(COMPONENT).length).toBeGreaterThan(8)
  })

  /** 验证组件与静态文件的顶点圆几何完全一致。 */
  it('顶点圆几何逐个一致', () => {
    expect(circleGeometry(COMPONENT)).toEqual(circleGeometry(STATIC_FILE))
    expect(circleGeometry(COMPONENT).length).toBeGreaterThan(4)
  })

  /** 验证组件仅使用语义色彩变量而不硬编码色值。 */
  it('组件只用语义 token，不写死色值——否则换肤时它是第一个出问题的', () => {
    expect(COMPONENT).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(COMPONENT).toContain('var(--accent-primary)')
  })

  /** 验证静态图标文件包含独立色值而不依赖 CSS 变量。 */
  it('静态件必须自带取值：浏览器渲染 favicon 时读不到页面的 CSS 变量', () => {
    expect(STATIC_FILE).not.toContain('var(--')
  })

  /** 验证入口页面已引用静态标志图标。 */
  it('index.html 挂着这枚 favicon', () => {
    expect(INDEX_HTML).toContain('href="/logo.svg"')
  })
})
