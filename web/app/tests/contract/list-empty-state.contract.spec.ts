/** @fileoverview 校验带筛选条件的列表页面按筛选状态区分空态文案，而非写死或省略空态配置。 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 前端页面源码目录路径
const PAGES = join(process.cwd(), 'app', 'src', 'pages')

// 识别页面是否具备筛选能力的特征模式
const FILTER_SIGNALS = [
  /\bkeyword\b/,
  /type="search"/,
  /placeholder="搜索/,
  /\bfilters\./,
]

const EXEMPT = new Map<string, string>() // 豁免检查的列表页面映射

/**
 * 递归收集目录下的全部 Vue 页面文件路径。
 *
 * @param dir 待扫描的目录路径。
 */
function collectViews(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      found.push(...collectViews(full))
      continue
    }
    if (entry.endsWith('.vue')) found.push(full)
  }
  return found
}

/**
 * 判断页面源码是否包含筛选交互。
 *
 * @param source 待检查的页面源码。
 */
function hasFilter(source: string): boolean {
  return FILTER_SIGNALS.some((pattern) => pattern.test(source))
}

/** 校验带筛选的列表空态规范。 */
describe('带筛选的列表必须分两种空', () => {
  /** 验证具备筛选条件的列表组件按筛选状态动态提供空态配置。 */
  it('凡是能筛的列表都按筛选状态给空态，而不是写死一句', () => {
    const missing = collectViews(PAGES).filter((path) => {
      const name = path.slice(path.lastIndexOf('/') + 1)
      if (EXEMPT.has(name)) return false
      const source = readFileSync(path, 'utf8')
      if (!source.includes('<DtDataView')) return false
      if (!hasFilter(source)) return false
      return /:empty="\{/.test(source) || !source.includes(':empty=')
    })

    expect(missing.map((path) => path.slice(PAGES.length + 1))).toEqual([])
  })
})
