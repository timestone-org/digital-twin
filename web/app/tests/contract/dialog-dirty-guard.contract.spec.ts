/** @fileoverview 校验包含多个输入控件的弹窗均启用未保存防误关保护。 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const PAGES = join(process.cwd(), 'app', 'src', 'pages') // 页面源码目录

const TEXT_INPUT = /<Dt(Input|Textarea|NumberInput)\b/g // 文本输入类控件匹配模式
const MIN_FIELDS = 2 // 触发防误关检查的最少字段数

// 豁免防误关检查的弹窗文件名及理由
const EXEMPT = new Map<string, string>([
  [
    'AcDataDialog.vue',
    '它是「看数」弹窗：里面的输入是查询条件，关掉重开一次就是了',
  ],
])

/**
 * 递归收集目录下的弹窗组件文件。
 * @param dir 待扫描目录路径
 */
function collectDialogs(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      found.push(...collectDialogs(full))
      continue
    }
    if (entry.endsWith('Dialog.vue')) found.push(full)
  }
  return found
}

/**
 * 统计源码中的文本输入控件数量。
 * @param source 组件源码文本
 */
function fieldCount(source: string): number {
  return source.match(TEXT_INPUT)?.length ?? 0
}

/** 验证多字段弹窗的防误关配置与豁免记录。 */
describe('多字段弹窗必须防误关', () => {
  /** 验证达到输入数量阈值的弹窗均传递了未保存状态。 */
  it('凡是有两个以上输入的弹窗都把 dirty 传给了 DtModal', () => {
    const missing = collectDialogs(PAGES).filter((path) => {
      const name = path.slice(path.lastIndexOf('/') + 1)
      if (EXEMPT.has(name)) return false
      const source = readFileSync(path, 'utf8')
      if (!source.includes('<DtModal')) return false
      if (fieldCount(source) < MIN_FIELDS) return false
      return !source.includes(':dirty=')
    })

    expect(missing.map((path) => path.slice(PAGES.length + 1))).toEqual([])
  })

  /** 验证豁免名单中的弹窗均存在且附有理由。 */
  it('豁免名单里的每一条都写了理由，且文件还在', () => {
    const names = collectDialogs(PAGES).map((path) =>
      path.slice(path.lastIndexOf('/') + 1),
    )
    for (const [name, reason] of EXEMPT) {
      expect(names).toContain(name)
      expect(reason.length).toBeGreaterThan(10)
    }
  })
})
