/** @fileoverview 校验样式中的颜色函数引用变量令牌时采用合法的逗号透明度语法。 */
import { readFileSync, readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB_ROOT = process.cwd() // 前端工作区根目录

const STYLE_EXTS = new Set(['.scss', '.css', '.vue']) // 参与检查的样式与组件文件扩展名

const SLASH_ALPHA = /\brgba?\(\s*var\(\s*--[a-zA-Z0-9-]+\s*\)\s*\// // 非法的斜杠透明度颜色函数匹配规则
const COMMA_ALPHA = /\brgba\(\s*var\(\s*--[a-zA-Z0-9-]+\s*\)\s*,/g // 合法的逗号透明度颜色函数匹配规则

const MIN_LEGAL = 50 // 合法颜色函数匹配的最低数量下限

// 需剥离的各类注释匹配规则
const COMMENTS = [
  /\/\*[\s\S]*?\*\//g,
  /(^|[^:])\/\/[^\n]*/g,
  /<!--[\s\S]*?-->/g,
]

/**
 * 将匹配到的注释替换为空白并保留原有换行数。
 * @param hit 匹配到的注释文本
 * @param head 注释前保留的字符
 */
function blankOut(hit: string, head: unknown): string {
  const lead = typeof head === 'string' && head !== '\n' ? head : ''
  const breaks = (hit.match(/\n/g) ?? []).length
  return lead + (breaks > 0 ? '\n'.repeat(breaks) : ' ')
}

/**
 * 移除文本中的注释内容。
 * @param text 待处理的源文件文本
 */
function stripComments(text: string): string {
  return COMMENTS.reduce((out, pattern) => out.replace(pattern, blankOut), text)
}

/**
 * 递归收集目录下的样式与组件文件路径。
 * @param dir 待遍历的目录路径
 */
function walk(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...walk(path))
    else if (STYLE_EXTS.has(extname(entry.name))) found.push(path)
  }
  return found
}

// 待扫描的前端源码根目录列表
const SOURCE_DIRS = [
  join(WEB_ROOT, 'app', 'src'),
  ...readdirSync(join(WEB_ROOT, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(WEB_ROOT, 'packages', entry.name, 'src')),
]

const illegal: string[] = []
let legalCount = 0
for (const dir of SOURCE_DIRS) {
  for (const path of walk(dir)) {
    const text = stripComments(readFileSync(path, 'utf8'))
    const where = path.slice(WEB_ROOT.length + 1)
    text.split('\n').forEach((line, at) => {
      if (SLASH_ALPHA.test(line)) illegal.push(`${where}:${at + 1}`)
    })
    legalCount += [...text.matchAll(COMMA_ALPHA)].length
  }
}

/** 校验源码中颜色函数的令牌透明度语法。 */
describe('颜色函数的语法', () => {
  /** 验证扫描覆盖足够数量的合法颜色函数用法。 */
  it('扫得出东西来，别让下面那条对着空表报绿', () => {
    expect(legalCount).toBeGreaterThanOrEqual(MIN_LEGAL)
  })

  /** 验证不存在使用斜杠透明度的变量令牌颜色函数。 */
  it('逗号三元组的令牌只配 rgba(var(--x), α)，不许配斜杠 alpha', () => {
    expect(illegal).toEqual([])
  })
})
