/** @fileoverview 校验页面表格组件的列定义与单元格插槽名称一一对应。 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const PAGES_ROOT = join(process.cwd(), 'app', 'src') // 应用源码根目录

const COLUMN_KEY = /\bkey:\s*'([A-Za-z0-9_]+)'/g // 列定义键名匹配模式
const SLOT_NAME = /#cell-([A-Za-z0-9_]+)=/g // 单元格插槽名匹配模式

/**
 * 递归收集目录下的 Vue 组件文件。
 * @param dir 待扫描目录路径
 */
function collectVueFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) found.push(...collectVueFiles(full))
    else if (entry.endsWith('.vue')) found.push(full)
  }
  return found
}

/**
 * 提取源码中全部表格列定义文本块。
 * @param source 组件源码文本
 */
function columnsBlock(source: string): string | null {
  const declaration = /const [A-Z_]*COLUMNS\b[^=]*=\s*\[/g
  const blocks: string[] = []
  for (const match of source.matchAll(declaration)) {
    const open = source.indexOf('[', match.index + match[0].length - 1)
    let depth = 0
    for (let index = open; index < source.length; index += 1) {
      const char = source[index]
      if (char === '[') depth += 1
      else if (char === ']') {
        depth -= 1
        if (depth === 0) {
          blocks.push(source.slice(open, index + 1))
          break
        }
      }
    }
  }
  return blocks.length > 0 ? blocks.join('\n') : null
}

/** 单个组件的列定义与插槽使用记录。 */
interface Usage {
  file: string
  columns: string[]
  slots: string[]
}

/** 扫描并汇总使用表格组件的页面列定义与插槽名。 */
function usages(): Usage[] {
  const found: Usage[] = []
  for (const file of collectVueFiles(PAGES_ROOT)) {
    const source = readFileSync(file, 'utf8')
    if (!source.includes('<DtDataView') && !source.includes('<DtTable'))
      continue
    const block = columnsBlock(source)
    if (block === null) continue
    found.push({
      file,
      columns: [...block.matchAll(COLUMN_KEY)].map((m) => m[1] ?? ''),
      slots: [...source.matchAll(SLOT_NAME)].map((m) => m[1] ?? ''),
    })
  }
  return found
}

const USAGES = usages() // 表格列定义与插槽使用记录列表

/** 验证表格列定义与单元格插槽名称保持一致。 */
describe('列定义与单元格插槽', () => {
  /** 验证扫描结果包含预期的表格页面数量。 */
  it('确实扫到了用到表格的页面（扫不到就等于这条闸没跑）', () => {
    expect(USAGES.length).toBeGreaterThanOrEqual(4)
  })

  /** 验证组件内所有单元格插槽名均对应已定义的列。 */
  it.each(USAGES.map((u) => [u.file, u] as const))(
    '%s 的插槽名都对得上某一列',
    (_file, usage) => {
      const unknown = usage.slots.filter((s) => !usage.columns.includes(s))
      expect(unknown).toEqual([])
    },
  )

  /** 验证已定义的每一列均有对应的单元格插槽。 */
  it.each(USAGES.map((u) => [u.file, u] as const))(
    '%s 的每一列都有插槽，不会静静渲染成占位符',
    (_file, usage) => {
      const missing = usage.columns.filter((c) => !usage.slots.includes(c))
      expect(missing).toEqual([])
    },
  )
})
