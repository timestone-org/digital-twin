/**
 * @fileoverview ModuleStatusOverlay 样式布局与无障碍指针行为的静态契约测试。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = path.dirname(fileURLToPath(import.meta.url)) // 当前测试文件目录
// 待校验的组件源码文本
const SOURCE = readFileSync(
  path.resolve(HERE, '../src/ModuleStatusOverlay.vue'),
  'utf-8',
)

/**
 * 提取指定 CSS 选择器的声明块文本并忽略注释行。
 * @param selector 目标 CSS 选择器
 */
function ruleBody(selector: string): string {
  const at = SOURCE.indexOf(`${selector} {`)
  expect(at, `样式里找不到 ${selector}`).toBeGreaterThan(-1)
  const open = SOURCE.indexOf('{', at)
  return SOURCE.slice(open, SOURCE.indexOf('\n}', open)).replace(
    /^\s*\/\/.*$/gm,
    '',
  )
}

/** 验证契约测试已成功读取组件源码。 */
describe('扫描器确实读到了源码', () => {
  /** 验证源码包含角标选择器以避免断言假绿。 */
  it('扫空会让下面每条断言假绿', () => {
    expect(SOURCE).toContain('.dt-module-status--badge')
  })
})

/** 验证状态浮层与角标的定位、穿透与配色契约。 */
describe('角标不许挡住模块自己的内容', () => {
  /** 验证状态基类具备绝对定位与指针穿透。 */
  it('基类给了绝对定位与不吃指针，角标与薄纱都继承这两条', () => {
    const base = ruleBody('.dt-module-status')

    expect(base).toContain('position: absolute')
    expect(base).toContain('pointer-events: none')
  })

  /** 验证薄纱层铺满容器且不拦截指针事件。 */
  it('薄纱铺满整格，同样不吃指针', () => {
    const veil = ruleBody('.dt-module-status__veil')

    expect(veil).toContain('position: absolute')
    expect(veil).toContain('inset: 0')
    expect(veil).toContain('pointer-events: none')
  })

  /** 验证角标固定在右上角且不铺满容器。 */
  it('角标钉在右上角，且不许铺满整格', () => {
    const badge = ruleBody('.dt-module-status--badge')

    expect(badge).toMatch(/\btop:/)
    expect(badge).toMatch(/\bright:/)
    expect(badge).not.toContain('inset: 0')
  })

  /** 验证角标颜色使用语义警告变量。 */
  it('角标走 --state-warning，不写死颜色', () => {
    const badge = ruleBody('.dt-module-status--badge')

    expect(badge).toContain('var(--state-warning)')
  })
})
