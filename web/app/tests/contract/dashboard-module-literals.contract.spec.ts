/** @fileoverview 校验大屏运行时与编辑器源码中不按模块类型字面量分支，确保能力由模块声明驱动。 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getModule, listModules, registerBuiltinModules } from '@dt/modules'

const WEB_ROOT = process.cwd() // 前端工作区根目录

// 待扫描的编辑器与运行时源码目录
const SCANNED = [
  join(WEB_ROOT, 'app', 'src', 'pages', 'DashboardEditor'),
  join(WEB_ROOT, 'app', 'src', 'pages', 'DashboardView'),
  join(WEB_ROOT, 'app', 'src', 'pages', 'Home'),
  join(WEB_ROOT, 'app', 'src', 'features', 'dashboard'),
  join(WEB_ROOT, 'app', 'src', 'runtime'),
  join(WEB_ROOT, 'app', 'src', 'bootstrap'),
  join(WEB_ROOT, 'packages', 'runtime', 'src'),
]

// 待扫描的编辑器相关通用文件
const SCANNED_FILES = [
  join(WEB_ROOT, 'app', 'src', 'composables', 'useDashboardDoc.ts'),
  join(WEB_ROOT, 'app', 'src', 'composables', 'useDashboardEditor.ts'),
  join(WEB_ROOT, 'app', 'src', 'composables', 'useEditorHistory.ts'),
  join(WEB_ROOT, 'app', 'src', 'composables', 'usePointPicker.ts'),
  join(WEB_ROOT, 'app', 'src', 'composables', 'useDashboardValues.ts'),
  join(WEB_ROOT, 'app', 'src', 'api', 'dashboard.ts'),
  join(WEB_ROOT, 'app', 'src', 'api', 'dashboardWire.ts'),
]

registerBuiltinModules()

const MODULE_TYPES = listModules().map((manifest) => manifest.type) // 已注册模块类型列表

/**
 * 递归收集目录下的源码文件。
 * @param dir 待扫描目录路径
 */
function collectSources(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) found.push(...collectSources(full))
    else if (entry.endsWith('.vue') || entry.endsWith('.ts')) found.push(full)
  }
  return found
}

/**
 * 移除源码文本中的注释内容。
 * @param source 原始源码文本
 */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

// 全部待扫描源码文件路径
const SOURCES = [
  ...SCANNED.flatMap((dir) => collectSources(dir)),
  ...SCANNED_FILES,
]

const REGION_QUALIFIED = /\bregion\b\s*(?:={1,3}|!==?|:)\s*$/ // 区域字段赋值或比较前缀

/**
 * 查找源码中作为模块类型使用的字面量。
 * @param source 源码文本
 * @param types 已注册模块类型列表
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

/** 验证扫描范围与源码中零模块类型字面量约束。 */
describe('模块类型字面量', () => {
  /** 验证扫描覆盖足够的源码且存在已注册模块类型。 */
  it('确实扫到了源码，也确实有已注册的模块类型', () => {
    expect(SOURCES.length).toBeGreaterThan(15)
    expect(MODULE_TYPES.length).toBeGreaterThan(0)
  })

  /** 验证显式列出的编辑器文件均存在。 */
  it('点名的那几份文件确实存在，路径没写错', () => {
    const missing = SCANNED_FILES.filter((path) => !statSync(path).isFile())

    expect(missing).toEqual([])
  })

  /** 验证运行时与编辑器源码不包含模块类型字面量。 */
  it('运行时与编辑器的源码里一个都不出现', () => {
    const offenders = SOURCES.flatMap((file) =>
      typeLiteralsIn(code(readFileSync(file, 'utf8')), MODULE_TYPES).map(
        (type) => `${type} @ ${file}`,
      ),
    )

    expect(offenders).toEqual([])
  })

  /** 验证检测规则能够识别模块类型字面量比较。 */
  it('扫描器认得出真有字面量的那一行', () => {
    expect(
      typeLiteralsIn("if (node.moduleType === 'header') {", MODULE_TYPES),
    ).toEqual(['header'])
  })

  /** 验证区域字段使用的同名字面量不会被误报。 */
  it('把字面量当区域值用的那一处放行', () => {
    expect(
      typeLiteralsIn("const y = manifest.region === 'footer' ? 1 : 0", [
        'footer',
      ]),
    ).toEqual([])
    expect(
      typeLiteralsIn("const pinned = { region: 'footer' }", ['footer']),
    ).toEqual([])
  })

  /** 验证同行混用区域值与模块类型字面量时仍能检出违规项。 */
  it('同一行里夹带的模块类型判断不跟着区域值一起放行', () => {
    expect(
      typeLiteralsIn(
        "if (m.region === 'footer' && node.moduleType === 'header') {",
        ['footer', 'header'],
      ),
    ).toEqual(['header'])
  })
})

/** 验证模块能力通过清单声明而非类型硬编码驱动。 */
describe('能力靠声明而不是靠类型', () => {
  /** 验证内置模块均声明了各自的能力字段。 */
  it('内置模块各自声明了自己的能力，编辑器据此分支', () => {
    const container = listModules().filter(
      (manifest) => manifest.isContainer === true,
    )
    const pinned = listModules().filter(
      (manifest) => manifest.region !== undefined,
    )

    expect(container.length).toBeGreaterThan(0)
    expect(pinned.length).toBeGreaterThan(0)
  })

  /** 验证模块注册表支持按类型获取对应清单。 */
  it('注册表按 type 取得到清单，模块库因此不必认识具体类型', () => {
    for (const type of MODULE_TYPES) {
      expect(getModule(type)?.type).toBe(type)
    }
  })
})
