/** @fileoverview 验证应用启动期的静态依赖图不包含重型三维库或其桶入口。 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const WEB_ROOT = process.cwd() // 前端工作区根目录
const ENTRY = join(WEB_ROOT, 'app', 'src', 'main.ts') // 应用启动入口文件路径
const APP_SRC = join(WEB_ROOT, 'app', 'src') // 应用源码根目录
const PACKAGES = join(WEB_ROOT, 'packages') // 共享工作区包根目录

// 匹配静态导入或重导出语句的表达式
const FROM_CLAUSE =
  /(?:^|\n)\s*(?:import|export)(?<clause>[\s\S]*?)\bfrom\s*['"](?<target>[^'"]+)['"]/g
const SIDE_EFFECT = /(?:^|\n)\s*import\s*['"](?<target>[^'"]+)['"]/g // 匹配副作用导入语句的表达式
const FOLLOWED_SUFFIXES = ['', '.ts', '.vue', '/index.ts', '/index.vue'] // 路径解析尝试的后缀顺序
const SOURCE_SUFFIXES = ['.ts', '.vue'] // 参与依赖遍历的源文件后缀

/**
 * 若路径指向常规文件则读取其文本内容，否则返回 null。
 * @param path 目标文件路径
 */
function readIfFile(path: string): string | null {
  return existsSync(path) && statSync(path).isFile()
    ? readFileSync(path, 'utf8')
    : null
}

/**
 * 将无后缀模块路径解析为实际存在的源码文件路径。
 * @param base 基础路径
 */
function resolveFile(base: string): string | null {
  for (const suffix of FOLLOWED_SUFFIXES) {
    const candidate = base + suffix
    if (
      SOURCE_SUFFIXES.some((extension) => candidate.endsWith(extension)) &&
      existsSync(candidate) &&
      statSync(candidate).isFile()
    ) {
      return candidate
    }
  }
  return null
}

/**
 * 提取包清单中的字符串子路径导出映射。
 * @param manifest 包清单 JSON 文本
 */
function exportsOf(manifest: string): Record<string, string> {
  const parsed: unknown = JSON.parse(manifest)
  if (typeof parsed !== 'object' || parsed === null) return {}
  if (!('exports' in parsed)) return {}
  const table = parsed.exports
  if (typeof table !== 'object' || table === null) return {}
  const found: Record<string, string> = {}
  for (const key of Object.keys(table)) {
    const target = Reflect.get(table, key) as unknown
    if (typeof target === 'string') found[key] = target
  }
  return found
}

/**
 * 将工作区包导入标识符解析为包内源文件路径。
 * @param specifier 模块导入标识符
 */
function resolvePackage(specifier: string): string | null {
  const [, name, subpath] =
    /^@dt\/([a-z0-9-]+)(?:\/(.+))?$/.exec(specifier) ?? []
  if (name === undefined) return null
  const root = join(PACKAGES, name)
  const manifest = readIfFile(join(root, 'package.json'))
  if (manifest === null) return null
  const target =
    exportsOf(manifest)[subpath === undefined ? '.' : `./${subpath}`]
  if (target !== undefined) return resolveFile(join(root, target))
  return subpath === undefined ? resolveFile(join(root, 'src', 'index')) : null
}

/**
 * 根据当前文件位置将模块标识符解析为本地源文件路径。
 * @param specifier 模块导入标识符
 * @param fromFile 发起导入的文件路径
 */
function resolveSpecifier(specifier: string, fromFile: string): string | null {
  if (specifier.startsWith('.')) {
    return resolveFile(resolve(dirname(fromFile), specifier))
  }
  if (specifier.startsWith('@/')) {
    return resolveFile(join(APP_SRC, specifier.slice(2)))
  }
  return resolvePackage(specifier)
}

/**
 * 从源码文本中提取全部非类型静态导入标识符。
 * @param source 模块源码文本
 */
function specifiersOf(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(FROM_CLAUSE)) {
    if ((match.groups?.clause ?? '').trim().startsWith('type ')) continue
    found.push(match.groups?.target ?? '')
  }
  for (const match of source.matchAll(SIDE_EFFECT)) {
    found.push(match.groups?.target ?? '')
  }
  return found
}

/** 启动期静态依赖图遍历结果。 */
interface StartupGraph {
  files: string[]
  external: string[]
}

/**
 * 从入口文件出发收集全部可达本地模块与外部依赖。
 * @param entry 启动入口文件路径
 */
function crawl(entry: string): StartupGraph {
  const files = new Set<string>()
  const external = new Set<string>()
  const queue = [entry]
  while (queue.length > 0) {
    const current = queue.pop()
    if (current === undefined || files.has(current)) continue
    files.add(current)
    const source = readIfFile(current)
    if (source === null) continue
    for (const specifier of specifiersOf(source)) {
      const resolved = resolveSpecifier(specifier, current)
      if (resolved === null) external.add(specifier)
      else queue.push(resolved)
    }
  }
  return { files: [...files], external: [...external] }
}

const graph = crawl(ENTRY)

/** 校验应用壳的启动期静态依赖约束。 */
describe('应用壳的启动图', () => {
  /** 校验启动依赖遍历能够发现入口以外的本地模块与外部依赖。 */
  it('爬到了入口之外的真实模块，爬虫本身没有空转', () => {
    expect(graph.files).toContain(ENTRY)
    expect(graph.files).toContain(join(APP_SRC, 'App.vue'))
    expect(graph.files.length).toBeGreaterThan(20)
    expect(graph.external).toContain('vue')
  })

  /** 校验启动静态依赖中不包含 three。 */
  it('静态依赖里没有 three', () => {
    const heavy = graph.external.filter(
      (specifier) => specifier === 'three' || specifier.startsWith('three/'),
    )

    expect(heavy).toEqual([])
  })

  /** 校验启动期未从 @dt/three-core 桶入口引入模块。 */
  it('没有任何文件从 @dt/three-core 的桶文件进来', () => {
    const barrel = graph.files.filter((path) =>
      path.startsWith(join(PACKAGES, 'three-core', 'src')),
    )
    const allowed = join(PACKAGES, 'three-core', 'src', 'host.ts')

    expect(barrel.filter((path) => path !== allowed)).toEqual([])
  })
})
