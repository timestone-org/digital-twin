/**
 * @fileoverview 验证宿主注入接缝模块的依赖边界与导出契约，确保启动入口不引入渲染依赖。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

// three-core 源码根目录
const PACKAGE_ROOT = join(process.cwd(), 'packages', 'three-core', 'src')
const HOST_SOURCE = readFileSync(join(PACKAGE_ROOT, 'host.ts'), 'utf8') // host 入口源码
const BARREL_SOURCE = readFileSync(join(PACKAGE_ROOT, 'index.ts'), 'utf8') // 包主入口源码
// 静态导入与重导出目标路径匹配模式
const IMPORT_SPECIFIER = /(?:import|export)[\s\S]*?from\s*'(?<target>[^']+)'/g
// 非纯类型的值导入语句匹配模式
const VALUE_IMPORT = /^\s*import\s+(?!type\s)[\s\S]*?from\s*'[^']+'/gm

/**
 * 提取源码中所有静态导入与重导出的模块路径。
 * @param source 待解析的源码文本
 */
function specifiersOf(source: string): string[] {
  return [...source.matchAll(IMPORT_SPECIFIER)].map(
    (match) => match.groups?.target ?? '',
  )
}

/** 验证注入接缝与包入口的依赖隔离契约。 */
describe('注入接缝的依赖面', () => {
  /** 验证宿主接缝模块不包含任何值导入语句。 */
  it('host.ts 没有任何**值**导入', () => {
    expect([...HOST_SOURCE.matchAll(VALUE_IMPORT)]).toEqual([])
  })

  /** 验证宿主接缝模块不引用 three 依赖。 */
  it('host.ts 的正文里不出现 three', () => {
    expect(HOST_SOURCE.includes("'three")).toBe(false)
    expect(HOST_SOURCE.includes('"three')).toBe(false)
  })

  /** 验证包主入口顶部声明了启动期入口约束。 */
  it('桶文件顶部写明了启动期禁止从这里进', () => {
    expect(BARREL_SOURCE.startsWith('// ⚠')).toBe(true)
    expect(BARREL_SOURCE).toContain('@dt/three-core/host')
  })

  /** 验证包主入口导出渲染组件与宿主接缝模块。 */
  it('桶文件确实会拖进 three，深路径才是接缝', () => {
    expect(specifiersOf(BARREL_SOURCE)).toContain('./TwinScene.vue')
    expect(specifiersOf(BARREL_SOURCE)).toContain('./host')
  })
})
