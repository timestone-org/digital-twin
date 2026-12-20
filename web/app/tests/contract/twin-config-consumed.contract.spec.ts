/**
 * @fileoverview 校验孪生配置契约中的所有字段均被渲染层消费或登记在明确豁免清单中。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB_ROOT = process.cwd() // 前端工作区根目录
const TYPES_FILE = join(WEB_ROOT, 'packages', 'twin-config', 'src', 'types.ts') // 孪生契约类型定义文件

// 渲染侧源码目录列表
const CONSUMER_DIRS = [
  join(WEB_ROOT, 'packages', 'three-core', 'src'),
  join(WEB_ROOT, 'packages', 'modules', 'src'),
  join(WEB_ROOT, 'packages', 'twin-config', 'src'),
]

const NOT_CONSUMERS = ['types.ts', 'normalize', 'constants.ts', 'index.ts'] // 排除的非消费侧文件名特征

// 仅由编辑器消费且无需渲染层读取的字段
const EDITOR_ONLY = new Set([
  'folders', // 编辑器分组字段
  'itemIds', // 编辑器分组成员字段
])

// 已确认当前渲染方式不消费且留存原因的字段
const KNOWN_DEAD = new Map<string, string>([
  [
    'originalMaterials',
    '本项目从不做统一提亮，恒等于 true 的行为；要让 false 有意义得先有材质增强',
  ],
  [
    'reflection',
    '三档一律按 none 处理：soft/mirror 要么加一次离屏反射渲染、要么上实时环境贴图，' +
      '都是每帧多渲一遍场景的开销，而底座只是暗场展示的装饰件（见 sceneEffects.ts）',
  ],
])

/**
 * 递归收集指定目录下的消费侧源码文件路径。
 * @param dir 待扫描的目录路径
 */
function sourcesIn(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue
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

/** 汇总所有消费侧源码并移除注释后的文本。 */
function consumerText(): string {
  return CONSUMER_DIRS.flatMap((dir) => sourcesIn(dir))
    .map((file) => stripComments(readFileSync(file, 'utf8')))
    .join('\n')
}

/** 提取契约类型文件中全部导出的接口字段名。 */
function contractFields(): { iface: string; field: string }[] {
  const text = readFileSync(TYPES_FILE, 'utf8')
  const found: { iface: string; field: string }[] = []
  for (const block of text.matchAll(
    /export interface (\w+)\s*\{([\s\S]*?)\n\}/g,
  )) {
    const body = stripComments(block[2] ?? '')
    for (const field of body.matchAll(/^\s*(\w+)\??\s*:/gm)) {
      found.push({ iface: block[1] ?? '', field: field[1] ?? '' })
    }
  }
  return found
}

const HAYSTACK = consumerText() // 去注释后的消费侧源码汇总
const FIELDS = contractFields() // 契约接口字段清单

/**
 * 判断字段名是否在消费侧源码中被实际读取。
 * @param field 待检查的字段名
 */
function isRead(field: string): boolean {
  return new RegExp(`[.'"\\[]${field}\\b|\\b${field}\\s*[,:}]`).test(HAYSTACK)
}

/** 校验孪生契约字段的消费覆盖率与豁免有效性。 */
describe('孪生契约的字段都有人读', () => {
  /** 确认字段提取逻辑有效且包含基准字段。 */
  it('抽得出字段来，别让正则悄悄失效', () => {
    expect(FIELDS.length).toBeGreaterThan(50)
    expect(FIELDS.map((item) => item.field)).toContain('showGroundGrid')
  })

  /** 校验每个契约字段都被消费或登记在豁免清单中。 */
  it('每个字段要么被渲染层读过，要么在两张豁免清单里', () => {
    const dead = FIELDS.filter(
      (item) =>
        !EDITOR_ONLY.has(item.field) &&
        !KNOWN_DEAD.has(item.field) &&
        !isRead(item.field),
    ).map((item) => `${item.iface}.${item.field}`)

    expect(dead).toEqual([])
  })

  /** 校验豁免清单中不存在已从契约移除的陈旧字段。 */
  it('豁免清单里的字段都还在契约里', () => {
    const names = new Set(FIELDS.map((item) => item.field))
    const stale = [...EDITOR_ONLY, ...KNOWN_DEAD.keys()].filter(
      (field) => !names.has(field),
    )

    expect(stale).toEqual([])
  })

  /** 校验未消费豁免字段均提供了原因说明。 */
  it('每条「画不出来」的豁免都写了原因', () => {
    for (const [field, reason] of KNOWN_DEAD) {
      expect(reason.length, `${field} 的豁免没写原因`).toBeGreaterThan(10)
    }
  })
})
