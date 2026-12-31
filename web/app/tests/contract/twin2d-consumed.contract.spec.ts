/**
 * @fileoverview 校验 2D 孪生文档契约中的全部字段均被渲染与画布层实际读取。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB_ROOT = process.cwd() // 前端工作区根目录

// 2D 孪生文档契约类型文件列表
const TYPE_FILES = [
  join(WEB_ROOT, 'packages', 'twin2d', 'src', 'types.ts'),
  join(WEB_ROOT, 'packages', 'twin2d', 'src', 'typesPrim.ts'),
]

// 消费侧源码目录列表
const CONSUMER_DIRS = [
  join(WEB_ROOT, 'packages', 'twin2d', 'src'),
  join(WEB_ROOT, 'packages', 'modules', 'src'),
  join(WEB_ROOT, 'app', 'src', 'pages', 'Twin2dEditor', 'components'),
]

// 排除的非消费侧文件名特征
const NOT_CONSUMERS = [
  'types.ts',
  'typesPrim.ts',
  'normalize',
  'constants.ts',
  'index.ts',
  'kinds.ts',
  'issues',
]

const NOT_CONSUMER_DIRS = ['node_modules', 'dist', 'inspector', 'fields'] // 排除的非消费侧目录名

const MIN_FIELDS = 200 // 契约字段数下限阈值

const MIN_CONSUMER_FILES = 40 // 消费侧文件数下限阈值

/**
 * 递归收集指定目录下的消费侧源码文件路径。
 * @param dir 待扫描的目录路径
 */
function sourcesIn(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    if (NOT_CONSUMER_DIRS.includes(entry)) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      found.push(...sourcesIn(full))
      continue
    }
    if (!entry.endsWith('.ts') && !entry.endsWith('.vue')) continue
    if (NOT_CONSUMERS.some((skip) => entry.includes(skip))) continue
    found.push(full)
  }
  return found
}

/**
 * 移除源码文本中的块注释与行注释。
 * @param source 原始源码文本
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '')
}

/** 契约接口中的单个字段描述。 */
interface ContractField {
  iface: string
  field: string
}

/** 提取契约类型文件中各导出接口的顶层字段。 */
function contractFields(): ContractField[] {
  const found: ContractField[] = []
  for (const file of TYPE_FILES) {
    const text = readFileSync(file, 'utf8')
    for (const block of text.matchAll(
      /export interface (\w+)\s*\{([\s\S]*?)\n\}/g,
    )) {
      const body = stripComments(block[2] ?? '')
      for (const field of body.matchAll(/^\s{2}(\w+)\??\s*:/gm)) {
        found.push({ iface: block[1] ?? '', field: field[1] ?? '' })
      }
    }
  }
  return found
}

const CONSUMER_FILES = CONSUMER_DIRS.flatMap((dir) => sourcesIn(dir)) // 消费侧源码文件清单
// 去注释后的消费侧源码汇总
const HAYSTACK = CONSUMER_FILES.map((file) =>
  stripComments(readFileSync(file, 'utf8')),
).join('\n')
const FIELDS = contractFields() // 契约字段清单

/**
 * 判断字段名是否在消费侧源码中被实际读取。
 * @param field 待检查的字段名
 */
function isRead(field: string): boolean {
  return new RegExp(`[.'"\\[]${field}\\b|\\b${field}\\s*[,:}]`).test(HAYSTACK)
}

/** 校验 2D 孪生契约字段均被消费侧读取。 */
describe('2D 孪生契约的字段都有人读', () => {
  /** 确认字段提取结果满足下限并包含关键字段。 */
  it('抽得出字段来，别让正则悄悄失效', () => {
    expect(FIELDS.length).toBeGreaterThan(MIN_FIELDS)
    expect(FIELDS.map((item) => item.field)).toContain('nonScalingStroke')
  })

  /** 确认消费侧文件扫描结果满足下限并包含关键组件。 */
  it('扫到了消费侧的文件，别让扫描器对着空表报绿', () => {
    expect(CONSUMER_FILES.length).toBeGreaterThan(MIN_CONSUMER_FILES)
    expect(
      CONSUMER_FILES.some((file) => file.endsWith('Twin2dMarkShape.vue')),
    ).toBe(true)
  })

  /** 确认检查器组件未被计入消费侧源码。 */
  it('写侧的检查器不算消费', () => {
    expect(CONSUMER_FILES.some((file) => file.includes('NodeInspector'))).toBe(
      false,
    )
  })

  /** 校验每个契约字段均被消费侧源码读取。 */
  it('每个字段都被画东西的那一层读过', () => {
    const dead = FIELDS.filter((item) => !isRead(item.field)).map(
      (item) => `${item.iface}.${item.field}`,
    )

    expect(dead).toEqual([])
  })
})
