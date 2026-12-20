/**
 * @fileoverview 运行时源码模块类型与绑定来源字面量无感知的静态契约测试。
 */
import { BINDING_SOURCE_KINDS } from '@dt/contracts'
import {
  __resetModules,
  listModules,
  registerBuiltinModules,
} from '@dt/modules'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const RUNTIME_SRC = join(process.cwd(), 'packages', 'runtime', 'src') // 运行时源码根目录

const SCRIPT_BLOCK = /<script[^>]*>(?<body>[\s\S]*?)<\/script>/g // 单文件组件脚本块匹配正则

/**
 * 递归收集指定目录下的 TypeScript 与 Vue 源文件。
 * @param root 起始目录路径
 */
function sourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') || entry.name.endsWith('.vue')
      ? [path]
      : []
  })
}

/**
 * 提取文件内参与校验的脚本文本。
 * @param path 文件路径
 * @param source 文件完整源码
 */
function scriptOf(path: string, source: string): string {
  if (!path.endsWith('.vue')) return source
  return [...source.matchAll(SCRIPT_BLOCK)]
    .map((match) => match.groups?.body ?? '')
    .join('\n')
}

/**
 * 查找脚本文本中作为引号字面量出现的目标词。
 * @param source 待检查脚本文本
 * @param words 禁止出现的字面量列表
 */
function quotedIn(source: string, words: readonly string[]): string[] {
  return words.filter(
    (word) => new RegExp(`['"\`]${word}['"\`]`).exec(source) !== null,
  )
}

/**
 * 扫描运行时目录并返回命中禁止字面量的文件与词项。
 * @param words 禁止出现的字面量列表
 */
function offenders(words: readonly string[]): string[] {
  return sourceFiles(RUNTIME_SRC).flatMap((path) =>
    quotedIn(scriptOf(path, readFileSync(path, 'utf8')), words).map(
      (word) => `${path}:${word}`,
    ),
  )
}

let moduleTypes: readonly string[] = []

beforeAll(() => {
  __resetModules()
  registerBuiltinModules()
  moduleTypes = listModules().map((manifest) => manifest.type)
})

afterAll(() => {
  __resetModules()
})

/** 验证静态扫描辅助函数本身能正确匹配脚本字面量。 */
describe('扫描器本身', () => {
  /** 验证扫描结果包含运行时源文件。 */
  it('扫到的源文件不是空的，扫描没有空转', () => {
    expect(sourceFiles(RUNTIME_SRC).length).toBeGreaterThan(0)
  })

  /** 验证扫描器能识别脚本中的引号字面量。 */
  it('认得出真有字面量的那一行', () => {
    expect(quotedIn("if (node.moduleType === 'header') {", ['header'])).toEqual(
      ['header'],
    )
  })

  /** 验证扫描器忽略模板与样式区块中的同名文本。 */
  it('不把模板与样式里的同名字符串算进来', () => {
    const sfc = [
      '<template><div class="header" /></template>',
      '<script setup lang="ts">const a = 1</script>',
      '<style scoped>.header { color: red }</style>',
    ].join('\n')

    expect(quotedIn(scriptOf('X.vue', sfc), ['header'])).toEqual([])
  })
})

/** 验证运行时源码不包含具体模块类型或来源种类字面量。 */
describe('运行时的无感知', () => {
  /** 验证所有已注册模块类型未硬编码在运行时源码中。 */
  it('已注册的模块类型一个都没出现在运行时源码里', () => {
    expect(offenders(moduleTypes)).toEqual([])
  })

  /** 验证所有绑定来源种类未硬编码在运行时源码中。 */
  it('绑定来源种类一个都没出现在运行时源码里', () => {
    expect(offenders(BINDING_SOURCE_KINDS)).toEqual([])
  })
})
