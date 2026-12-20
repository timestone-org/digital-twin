/**
 * @fileoverview 验证运行时、应用代码及模块包非清单源码中不存在硬编码的模块类型字面量。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

import { registerBuiltinModules } from '../src/registerBuiltins'
import { __resetModules, listModules } from '../src/registry'

const WEB_ROOT = process.cwd() // 前端工作区根目录

// 待扫描的源码根目录列表
const ROOTS = [
  join(WEB_ROOT, 'packages', 'runtime', 'src'),
  join(WEB_ROOT, 'app', 'src'),
  join(WEB_ROOT, 'packages', 'modules', 'src'),
]
const EXCLUDED = join(WEB_ROOT, 'packages', 'modules', 'src', 'modules') // 排除的模块实现目录

const SCRIPT_BLOCK = /<script[^>]*>(?<body>[\s\S]*?)<\/script>/g // 提取单文件组件脚本块的正则
// 识别区域值比较或赋值的正则
const REGION_QUALIFIED = /\bregion\b\s*(?:={1,3}|!==?|:)\s*$/

/**
 * 递归收集目录下除排除路径外的 TS 与 Vue 源文件。
 * @param root 扫描根目录路径
 */
function sourceFiles(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name)
    if (path === EXCLUDED) return []
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') || entry.name.endsWith('.vue')
      ? [path]
      : []
  })
}

/**
 * 提取源文件中的脚本内容，忽略单文件组件的模板与样式区块。
 * @param path 文件路径
 * @param source 文件完整文本
 */
function scriptOf(path: string, source: string): string {
  if (!path.endsWith('.vue')) return source
  return [...source.matchAll(SCRIPT_BLOCK)]
    .map((match) => match.groups?.body ?? '')
    .join('\n')
}

/**
 * 检索脚本文本中除区域值外出现的模块类型字面量。
 * @param source 待检查的脚本文本
 * @param types 已注册的模块类型列表
 */
function typeLiteralsIn(source: string, types: readonly string[]): string[] {
  const found: string[] = []
  for (const line of source.split('\n')) {
    for (const type of types) {
      const quoted = new RegExp(`['"\`]${type}['"\`]`, 'g')
      for (const match of line.matchAll(quoted)) {
        const before = line.slice(0, match.index)
        if (REGION_QUALIFIED.exec(before) === null) found.push(type)
      }
    }
  }
  return found
}

let types: readonly string[] = []

beforeAll(() => {
  __resetModules()
  registerBuiltinModules()
  types = listModules().map((manifest) => manifest.type)
})

/** 禁止硬编码模块类型字面量契约。 */
describe('模块类型字面量', () => {
  /** 验证每个扫描根目录均包含待检查源文件。 */
  it('每个扫描根都真的扫到了文件，扫描本身没有空转', () => {
    const empty = ROOTS.filter((root) => sourceFiles(root).length === 0)

    expect(empty).toEqual([])
  })

  /** 验证各扫描范围内源码均不含模块类型字面量。 */
  it('运行时、编辑器页面与本包的非清单代码里一处都没有', () => {
    const offenders = ROOTS.flatMap(sourceFiles).flatMap((path) =>
      typeLiteralsIn(scriptOf(path, readFileSync(path, 'utf8')), types).map(
        (type) => `${path}:${type}`,
      ),
    )

    expect(offenders).toEqual([])
  })

  /** 验证扫描器能够检出真实模块类型字面量比较。 */
  it('扫描器认得出真有字面量的那一行', () => {
    expect(
      typeLiteralsIn("if (node.moduleType === 'header') {", types),
    ).toEqual(['header'])
  })

  /** 验证扫描器忽略模板与样式区块中的同名字符串。 */
  it('扫描器不把模板与样式里的同名字符串算进来', () => {
    const sfc = [
      '<template><div class="header" /></template>',
      '<script setup lang="ts">const a = 1</script>',
      '<style scoped>.header { color: red }</style>',
    ].join('\n')

    expect(typeLiteralsIn(scriptOf('X.vue', sfc), types)).toEqual([])
  })

  /** 验证扫描器放行作为区域值的同名字符串。 */
  it('把字面量当区域值用的那一处放行', () => {
    expect(
      typeLiteralsIn("if (manifest.region === 'header') {", types),
    ).toEqual([])
    expect(
      typeLiteralsIn("const pinned = { region: 'header' }", types),
    ).toEqual([])
  })

  /** 验证同一行中与区域判断并存的模块类型字面量仍被检出。 */
  it('同一行里夹带的模块类型判断不跟着区域值一起放行', () => {
    expect(
      typeLiteralsIn(
        "if (m.region === 'header' && node.moduleType === 'twin-view') {",
        types,
      ),
    ).toEqual(['twin-view'])
  })
})
