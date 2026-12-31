/** @fileoverview 校验应用与公共界面样式中引用的每个 CSS 变量均存在定义。 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TOKEN_CSS_VAR } from '@dt/tokens'

const WEB_ROOT = process.cwd() // 前端工作区根目录
// 待扫描的源码根目录列表
const SCAN_ROOTS = [
  join(WEB_ROOT, 'app', 'src'),
  join(WEB_ROOT, 'packages', 'ui', 'src'),
]
const TOKENS_SCSS = join(WEB_ROOT, 'packages', 'tokens', 'src', 'tokens.scss') // 静态令牌样式文件路径
const STYLE_SUFFIXES = ['.vue', '.scss', '.css', '.ts'] // 参与扫描的文件后缀列表

const USAGE = /var\(\s*(--[a-z0-9-]+)(#\{)?/gi // 样式变量引用匹配规则
const DECLARATION = /(?<![\w(-])(--[a-z0-9-]+)\s*:/g // 样式属性形式的变量声明匹配规则
const BOUND_DECLARATION = /['"](--[a-z0-9-]+)['"]\s*:/g // 对象键形式的变量声明匹配规则

/**
 * 递归收集目录下指定后缀的文件路径。
 * @param root 待遍历的根目录路径
 */
function walk(root: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(root)) {
    const path = join(root, entry)
    if (statSync(path).isDirectory()) {
      found.push(...walk(path))
    } else if (STYLE_SUFFIXES.some((suffix) => entry.endsWith(suffix))) {
      found.push(path)
    }
  }
  return found
}

/** 收集全部已定义的 CSS 变量名称集合。 */
function declaredNames(): Set<string> {
  const declared = new Set<string>(Object.values(TOKEN_CSS_VAR))
  collectDeclarations(readFileSync(TOKENS_SCSS, 'utf8'), declared)
  for (const path of [
    'runtime/src/cardVars.ts',
    'runtime/src/ModuleRenderer.vue',
    'runtime/src/styles/chrome.scss',
    'modules/src/modules/data-table/look.ts',
  ]) {
    const source = stripComments(
      readFileSync(join(WEB_ROOT, 'packages', path), 'utf8'),
    )
    collectDeclarations(source, declared)
    for (const match of source.matchAll(
      /(?:put\(\s*out,\s*|out\[)['"](--[a-z0-9-]+)['"]/g,
    )) {
      if (match[1]) declared.add(match[1])
    }
  }
  for (const root of SCAN_ROOTS) {
    for (const file of walk(root)) {
      collectDeclarations(readFileSync(file, 'utf8'), declared)
    }
  }
  return declared
}

/**
 * 移除文本中的块注释与整行注释。
 * @param source 待处理的源码文本
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * 从源码文本中提取 CSS 变量声明并写入目标集合。
 * @param source 待扫描的源码文本
 * @param into 用于收集变量名的目标集合
 */
function collectDeclarations(source: string, into: Set<string>): void {
  for (const pattern of [DECLARATION, BOUND_DECLARATION]) {
    for (const match of source.matchAll(pattern)) {
      const name = match[1]
      if (name !== undefined) into.add(name)
    }
  }
}

/** 校验样式中的 CSS 变量引用完整性。 */
describe('样式里的 CSS 变量', () => {
  /** 验证已扫描到足够数量的源文件。 */
  it('扫到了源文件', () => {
    expect(SCAN_ROOTS.flatMap(walk).length).toBeGreaterThan(50)
  })

  /** 验证每个非插值变量引用均存在定义。 */
  it('每个 var(--…) 都有定义处', () => {
    const declared = declaredNames()
    const unknown: string[] = []
    for (const root of SCAN_ROOTS) {
      for (const file of walk(root)) {
        const source = stripComments(readFileSync(file, 'utf8'))
        for (const match of source.matchAll(USAGE)) {
          const name = match[1]
          const interpolated = match[2] !== undefined
          if (name === undefined || interpolated || declared.has(name)) continue
          unknown.push(`${file.replace(WEB_ROOT, '')} → ${name}`)
        }
      }
    }
    expect(unknown).toEqual([])
  })
})
