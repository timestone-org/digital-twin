/** @fileoverview 校验样式中无回落值的 CSS 变量引用均存在对应声明。 */
import { readFileSync, readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB_ROOT = process.cwd() // 前端工作区根目录

const DECL_EXTS = new Set(['.scss', '.css', '.vue', '.ts']) // 参与收集变量声明的文件扩展名
const USE_EXTS = new Set(['.scss', '.css', '.vue']) // 参与收集变量引用的文件扩展名

const DECLARED = /(--[a-zA-Z0-9-]+)\s*:/g // 样式表中的变量声明匹配规则
const DECLARED_IN_TS = /['"](--[a-zA-Z0-9-]+)['"]/g // 脚本字符串中的变量名声明匹配规则
const USED_BARE = /var\(\s*(--[a-zA-Z0-9-]+)\s*\)/g // 不带回落值的变量引用匹配规则

const MIN_DECLARED = 200 // 声明数量的扫描下限
const MIN_USED = 100 // 引用数量的扫描下限

/**
 * 递归收集目录下匹配扩展名的文件路径。
 * @param dir 待遍历的目录路径
 * @param exts 目标扩展名集合
 */
function walk(dir: string, exts: ReadonlySet<string>): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...walk(path, exts))
    else if (exts.has(extname(entry.name))) found.push(path)
  }
  return found
}

/**
 * 提取文本中匹配规则的第一个捕获组列表。
 * @param text 待匹配的源文件文本
 * @param pattern 匹配正则
 */
function matches(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map(([, name]) => name ?? '')
}

// 需剥离的各类注释匹配规则
const COMMENTS = [
  /\/\*[\s\S]*?\*\//g,
  /(^|[^:])\/\/[^\n]*/g,
  /<!--[\s\S]*?-->/g,
]

/**
 * 移除文本中的注释内容。
 * @param text 待处理的源文件文本
 */
function stripComments(text: string): string {
  return COMMENTS.reduce(
    (out, pattern) =>
      out.replace(pattern, (_hit: string, head: unknown) =>
        typeof head === 'string' ? head : ' ',
      ),
    text,
  )
}

// 待扫描的前端源码根目录列表
const SOURCE_DIRS = [
  join(WEB_ROOT, 'app', 'src'),
  ...readdirSync(join(WEB_ROOT, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(WEB_ROOT, 'packages', entry.name, 'src')),
]

const declared = new Set<string>()
for (const dir of SOURCE_DIRS) {
  for (const path of walk(dir, DECL_EXTS)) {
    const text = readFileSync(path, 'utf8')
    for (const name of matches(text, DECLARED)) declared.add(name)
    for (const name of matches(text, DECLARED_IN_TS)) declared.add(name)
  }
}

const used = new Map<string, string>()
for (const dir of SOURCE_DIRS) {
  for (const path of walk(dir, USE_EXTS)) {
    const text = stripComments(readFileSync(path, 'utf8'))
    for (const name of matches(text, USED_BARE)) {
      if (!used.has(name)) used.set(name, path.slice(WEB_ROOT.length + 1))
    }
  }
}

/** 校验无回落值 CSS 变量引用的有效性。 */
describe('CSS 变量名', () => {
  /** 验证已扫描到足够数量的变量声明与引用。 */
  it('扫得出东西来，别让下面那条对着空表报绿', () => {
    expect(declared.size).toBeGreaterThanOrEqual(MIN_DECLARED)
    expect(used.size).toBeGreaterThanOrEqual(MIN_USED)
  })

  /** 验证每个无回落值引用的变量名均存在声明。 */
  it('不带回落值引的每一个名字都真有人写', () => {
    const stray = [...used]
      .filter(([name]) => !declared.has(name))
      .map(([name, path]) => `${name} ← ${path}`)

    expect(stray).toEqual([])
  })
})
