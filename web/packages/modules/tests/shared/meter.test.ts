/**
 * @fileoverview 共用进度组件 CSS 变量清单与组件样式引用一致性的契约测试。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { METER_VAR_NAMES } from '../../src/shared/meter'

// 共用进度组件文件路径
const SOURCE = join(
  process.cwd(),
  'packages',
  'modules',
  'src',
  'shared',
  'MeterBar.vue',
)

const STYLE_BLOCK = /<style[^>]*>([\s\S]*?)<\/style>/g // 匹配 Vue 样式块
const VAR_REFERENCE = /var\(\s*(--dt-meter-[a-z0-9-]+)/g // 匹配进度件变量引用
const VAR_DECLARATION = /(--dt-meter-[a-z0-9-]+)\s*:/g // 匹配进度件变量声明
const MODULE_OWNED = /var\(\s*(--il-[a-z0-9-]+)/g // 匹配模块私有前缀变量

/** 读取并拼接组件文件中的全部样式块内容。 */
function styles(): string {
  const text = readFileSync(SOURCE, 'utf8')
  return [...text.matchAll(STYLE_BLOCK)]
    .map((match) => match[1] ?? '')
    .join('\n')
}

/**
 * 提取样式文本中匹配指定正则的唯一排序变量名。
 * @param pattern 变量匹配正则表达式
 */
function namesMatching(pattern: RegExp): string[] {
  const found = new Set<string>()
  for (const match of styles().matchAll(pattern)) {
    const name = match[1]
    if (name !== undefined) found.add(name)
  }
  return [...found].sort()
}

/** 提取样式块内自行声明的局部变量名。 */
function localVars(): string[] {
  return namesMatching(VAR_DECLARATION)
}

/** 提取样式块引用且需由调用方注入的变量名。 */
function injectedVars(): string[] {
  const local = new Set(localVars())
  return namesMatching(VAR_REFERENCE).filter((name) => !local.has(name))
}

/** 校验共用进度组件的 CSS 变量声明、引用与隔离规则。 */
describe('进度件的变量', () => {
  /** 验证样式块及进度件变量引用均可被正常扫描。 */
  it('扫描本身没有空转——样式块扫到了，也真扫出了变量', () => {
    expect(styles().length).toBeGreaterThan(0)
    expect(namesMatching(VAR_REFERENCE).length).toBeGreaterThan(0)
  })

  /** 验证待注入变量集合与 METER_VAR_NAMES 定义完全一致。 */
  it('名字联合与样式里的引用逐字相等', () => {
    expect(injectedVars()).toEqual([...METER_VAR_NAMES].sort())
  })

  /** 验证样式块仅声明预期的单个局部别名变量。 */
  it('自己声明的别名只有那一个，别名不许悄悄替掉注入的变量', () => {
    expect(localVars()).toEqual(['--dt-meter-ink'])
  })

  /** 验证共用组件样式中不包含任何模块私有 CSS 变量。 */
  it('共用件里一个模块私有变量都不剩', () => {
    expect(namesMatching(MODULE_OWNED)).toEqual([])
  })
})
