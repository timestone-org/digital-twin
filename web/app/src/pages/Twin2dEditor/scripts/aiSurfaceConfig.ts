/** @fileoverview 2D 孪生配置的分页读取、校验补丁与诊断工具。 */
import type { AssistantToolCall } from '@dt/contracts'
import type { Twin2dConfig, Twin2dIssue } from '@dt/twin2d'

import type { SurfaceSnapshot } from '@/features/ai/surfaces'

import type { Twin2dSurfaceDeps } from './aiSurfaceTypes'
import { twin2dScan } from './twin2dIssues'

// 二维孪生配置工具名称列表
export const TWIN_2D_CONFIG_TOOLS = [
  'twin2d.read_config',
  'twin2d.patch_config',
  'twin2d.diagnose',
] as const

// 可按实体标识访问的配置分区名称列表
const ENTITY_SECTIONS = [
  'nodes',
  'edges',
  'marks',
  'styles',
  'edgeStyles',
] as const
/** 实体类配置分区键。 */
type EntitySection = (typeof ENTITY_SECTIONS)[number]
/** 支持读写查询的配置分区键。 */
type Section = 'canvas' | EntitySection
const MAX_ITEMS = 20 // 单页最大返回条目数

/**
 * 执行二维配置工具，不属于本组时返回 null。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
export function runTwin2dConfigTool(
  deps: Twin2dSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot | null {
  if (!TWIN_2D_CONFIG_TOOLS.some((name) => name === call.name)) return null
  const config = deps.config()
  if (config === null) throw new Error('二维孪生配置还没读出来')
  if (call.name === 'twin2d.read_config') return readConfig(config, call)
  if (call.name === 'twin2d.patch_config')
    return patchConfig(deps, config, call)
  const { issues } = twin2dScan(config)
  return { issue_count: issues.length, issues }
}

/**
 * 读取指定配置分区或单条实体详情。
 * @param config 当前 2D 孪生配置
 * @param call 工具调用描述
 */
function readConfig(
  config: Twin2dConfig,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const section = sectionArg(call)
  const id = optionalText(call, 'id')
  if (section === 'canvas' || id !== undefined)
    return {
      section,
      ...(id ? { id } : {}),
      config: targetOf(config, section, id),
    }
  const keyword =
    optionalText(call, 'keyword')?.trim().toLocaleLowerCase() ?? ''
  const page = integerArg(call, 'page', 1, Number.MAX_SAFE_INTEGER)
  const limit = integerArg(call, 'limit', MAX_ITEMS, MAX_ITEMS)
  const items = config[section]
    .map((item) => ({
      id: item.id,
      name: nameOf(item),
    }))
    .filter((item) =>
      `${item.id} ${item.name}`.toLocaleLowerCase().includes(keyword),
    )
  const offset = (page - 1) * limit
  const hasMore = offset + limit < items.length
  return {
    section,
    items: items.slice(offset, offset + limit),
    page,
    limit,
    total: items.length,
    has_more: hasMore,
    next_page: hasMore ? page + 1 : null,
    is_truncated: hasMore,
  }
}

/**
 * 校验并将局部补丁应用到配置草稿。
 * @param deps 工作面依赖句柄
 * @param config 当前 2D 孪生配置
 * @param call 工具调用描述
 */
function patchConfig(
  deps: Twin2dSurfaceDeps,
  config: Twin2dConfig,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const section = sectionArg(call)
  const id = optionalText(call, 'id')
  const patch = call.arguments['patch']
  if (!isRecord(patch) || Object.keys(patch).length === 0)
    throw new Error('patch 必须是非空对象')
  if (Object.hasOwn(patch, 'id')) throw new Error('实体 id 不可修改')
  const current = targetOf(config, section, id)
  const merged = deepMerge(current, patch, 'patch')
  const candidate =
    section === 'canvas'
      ? { ...config, canvas: merged }
      : {
          ...config,
          [section]: config[section].map((item) =>
            item.id === id ? merged : item,
          ),
        }
  const scanned = validatedScan(config, candidate)
  const normalized = targetOf(scanned.live, section, id)
  requirePreservedValues(normalized, patch, 'patch')
  const changed = JSON.stringify(normalized) !== JSON.stringify(current)
  if (changed) deps.patchConfig(scanned.live)
  return {
    ok: true,
    changed,
    section,
    ...(id ? { id } : {}),
    config: normalized,
    is_saved: false,
    issues: scanned.issues,
    note: '已修改可撤销草稿，尚未保存；请核对实际配置与诊断。',
  }
}

/**
 * 校验候选配置是否引入新的严重问题。
 * @param config 修改前的配置
 * @param candidate 修改后的候选配置
 */
function validatedScan(config: Twin2dConfig, candidate: unknown) {
  const scanned = twin2dScan(candidate)
  const existing = new Set(twin2dScan(config).issues.map(issueKey))
  const introduced = scanned.issues.filter(
    (issue) =>
      !existing.has(issueKey(issue)) &&
      (issue.level === 'error' ||
        issue.code.startsWith('dangling-') ||
        issue.code.startsWith('dropped-') ||
        issue.code === 'prim-too-deep'),
  )
  if (introduced.length > 0)
    throw new Error(
      `修改未应用：${introduced.map((issue) => `${issue.at}：${issue.message}`).join('；')}`,
    )
  return scanned
}

/**
 * 获取配置分区或指定实体的字段映射。
 * @param config 当前 2D 孪生配置
 * @param section 目标分区
 * @param id 实体标识
 */
function targetOf(
  config: Twin2dConfig,
  section: Section,
  id: string | undefined,
): Record<string, unknown> {
  if (section === 'canvas') {
    if (id !== undefined) throw new Error('canvas 是单例配置，不接收 id')
    return Object.fromEntries(Object.entries(config.canvas))
  }
  if (id === undefined) throw new Error(`${section} 修改时必须给实体 id`)
  const found = config[section].find((item) => item.id === id)
  if (found === undefined) throw new Error(`${section} 里找不到 ${id}`)
  return Object.fromEntries(Object.entries(found))
}

/**
 * 提取配置条目的可读显示名称。
 * @param item 配置条目对象
 */
function nameOf(item: object): string {
  const body: Record<string, unknown> = Object.fromEntries(Object.entries(item))
  for (const key of ['name', 'label', 'text', 'id']) {
    const value = body[key]
    if (typeof value === 'string' && value !== '') return value
  }
  return ''
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']) // 禁止写入的原型危险键
const OPEN_MAP_KEYS = new Set(['tags', 'patch', 'enumMap']) // 允许自由增删键的映射字段
// 字体配置允许的字段集合
const FONT_KEYS = new Set([
  'family',
  'size',
  'weight',
  'letterSpacing',
  'color',
])
// 允许设为 null 的可空字段集合
const NULLABLE_KEYS = new Set([
  't',
  'box',
  'marker',
  'expr',
  'precision',
  'anim',
  'transition',
  'outline',
])

/**
 * 校验补丁值是否安全且数字有限。
 * @param value 待校验的值
 * @param path 当前字段路径
 */
function assertSafeValue(value: unknown, path: string): void {
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new Error(`${path} 必须是有限数字`)
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeValue(item, `${path}[${index}]`))
    return
  }
  if (!isRecord(value)) return
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key))
      throw new Error(`${path}.${key} 不是可配置字段`)
    assertSafeValue(item, `${path}.${key}`)
  }
}

/**
 * 合并开放键值映射补丁并删除置空键。
 * @param current 当前映射对象
 * @param patch 补丁映射对象
 * @param path 当前字段路径
 */
function mergeOpenMap(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  path: string,
): Record<string, unknown> {
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(key))
      throw new Error(`${path}.${key} 不是可配置字段`)
    const childPath = `${path}.${key}`
    assertSafeValue(value, childPath)
    if (value === null) {
      delete next[key]
    } else if (isRecord(current[key]) && isRecord(value)) {
      next[key] = mergeOpenMap(current[key], value, childPath)
    } else {
      next[key] = value
    }
  }
  return next
}

/**
 * 校验并合并字体配置补丁。
 * @param current 当前字体配置
 * @param patch 字体补丁对象
 * @param path 当前字段路径
 */
function mergeFont(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  path: string,
): Record<string, unknown> {
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (!FONT_KEYS.has(key)) throw new Error(`${path}.${key} 不是可配置字段`)
    const childPath = `${path}.${key}`
    if (value === null) {
      delete next[key]
      continue
    }
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new Error(`${childPath} 必须是有限数字`)
    const valid =
      key === 'weight'
        ? typeof value === 'number' || typeof value === 'string'
        : key === 'size' || key === 'letterSpacing'
          ? typeof value === 'number'
          : typeof value === 'string'
    if (!valid) throw new Error(`${childPath} 的值类型不符`)
    next[key] = value
  }
  return next
}

/**
 * 判断补丁是否切换了可辨识联合分支。
 * @param before 原始值
 * @param value 补丁值
 */
function isDiscriminatedSwitch(before: unknown, value: unknown): boolean {
  return (
    isRecord(before) &&
    isRecord(value) &&
    typeof before['kind'] === 'string' &&
    typeof value['kind'] === 'string' &&
    before['kind'] !== value['kind']
  )
}

/**
 * 校验并深度合并配置对象补丁。
 * @param current 当前配置对象
 * @param patch 待合并补丁对象
 * @param path 当前字段路径
 */
function deepMerge(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  path: string,
): Record<string, unknown> {
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(key) || !Object.hasOwn(current, key))
      throw new Error(`${path}.${key} 不是可配置字段`)
    const childPath = `${path}.${key}`
    const before = current[key]
    if (OPEN_MAP_KEYS.has(key)) {
      if (!isRecord(value)) throw new Error(`${childPath} 的值类型不符`)
      next[key] = mergeOpenMap(isRecord(before) ? before : {}, value, childPath)
      continue
    }
    if (key === 'font') {
      if (!isRecord(value)) throw new Error(`${childPath} 的值类型不符`)
      next[key] = mergeFont(isRecord(before) ? before : {}, value, childPath)
      continue
    }
    requireValueType(before, value, childPath, key)
    if (isDiscriminatedSwitch(before, value)) {
      assertSafeValue(value, childPath)
      next[key] = value
    } else if (isRecord(before) && isRecord(value)) {
      next[key] = deepMerge(before, value, childPath)
    } else {
      assertSafeValue(value, childPath)
      next[key] = value
    }
  }
  return next
}

/**
 * 检查值是否符合指定字段允许的联合类型。
 * @param key 字段名称
 * @param value 待校验的值
 */
function matchesUnionType(key: string, value: unknown): boolean {
  if (key === 'radius')
    return typeof value === 'number' || value === 'pill' || Array.isArray(value)
  if (key === 'weight')
    return typeof value === 'number' || typeof value === 'string'
  if (
    key === 'at' ||
    key === 'fill' ||
    key === 'placement' ||
    key === 'src' ||
    key === 'when'
  )
    return typeof value === 'string' || isRecord(value) || Array.isArray(value)
  return false
}

/**
 * 校验补丁值类型与原字段形状是否兼容。
 * @param before 原始值
 * @param value 补丁值
 * @param path 当前字段路径
 * @param key 字段名称
 */
function requireValueType(
  before: unknown,
  value: unknown,
  path: string,
  key: string,
): void {
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new Error(`${path} 必须是有限数字`)
  if (value === null && (before === null || NULLABLE_KEYS.has(key))) return
  if (
    before === null &&
    (typeof value === 'number' || typeof value === 'string' || isRecord(value))
  )
    return
  if (matchesUnionType(key, value)) return
  const sameShape = Array.isArray(before)
    ? Array.isArray(value)
    : isRecord(before)
      ? isRecord(value)
      : typeof before === typeof value
  if (!sameShape) throw new Error(`${path} 的值类型不符`)
}

/**
 * 判断归一化结果是否保留预期值。
 * @param actual 实际归一化值
 * @param expected 预期补丁值
 */
function matchesNormalized(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item, index) => matchesNormalized(actual[index], item))
    )
  }
  if (isRecord(expected) && isRecord(actual)) {
    return Object.entries(expected).every(
      ([k, v]) => Object.hasOwn(actual, k) && matchesNormalized(actual[k], v),
    )
  }
  return false
}

/**
 * 确认补丁中的每个值在归一化后未被静默改写。
 * @param normalized 归一化后的配置对象
 * @param patch 原始补丁对象
 * @param path 当前字段路径
 * @param parentKey 父级字段键名
 */
function requirePreservedValues(
  normalized: Record<string, unknown>,
  patch: Record<string, unknown>,
  path: string,
  parentKey = '',
): void {
  const sparseParent = OPEN_MAP_KEYS.has(parentKey) || parentKey === 'font'
  for (const [key, value] of Object.entries(patch)) {
    const actual = normalized[key]
    if (value === null && sparseParent && actual === undefined) continue
    if (isRecord(value) && isRecord(actual)) {
      requirePreservedValues(actual, value, `${path}.${key}`, key)
    } else if (!matchesNormalized(actual, value)) {
      throw new Error(
        `${path}.${key} 无效；归一化会改为 ${JSON.stringify(actual)}，请使用合法配置值`,
      )
    }
  }
}

/**
 * 解析并校验必填的配置分区参数。
 * @param call 工具调用描述
 */
function sectionArg(call: AssistantToolCall): Section {
  const given = call.arguments['section']
  if (given === 'canvas') return given
  const section = ENTITY_SECTIONS.find((one) => one === given)
  if (section === undefined)
    throw new Error('section 必须是 canvas/nodes/edges/marks/styles/edgeStyles')
  return section
}

/**
 * 读取可选的非空文本参数。
 * @param call 工具调用描述
 * @param key 参数键名
 */
function optionalText(
  call: AssistantToolCall,
  key: string,
): string | undefined {
  const value = call.arguments[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value === '')
    throw new Error(`${key} 必须是非空文本`)
  return value
}

/**
 * 读取并校验指定范围内的正整数参数。
 * @param call 工具调用描述
 * @param key 参数键名
 * @param fallback 缺省值
 * @param maximum 允许的最大值
 */
function integerArg(
  call: AssistantToolCall,
  key: string,
  fallback: number,
  maximum: number,
): number {
  const value = call.arguments[key] ?? fallback
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > maximum
  )
    throw new Error(`${key} 必须是 1 到 ${String(maximum)} 的整数`)
  return value
}

/**
 * 判断值是否为非数组普通对象。
 * @param value 待判断的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 生成诊断问题的唯一去重键。
 * @param issue 诊断问题条目
 */
function issueKey(issue: Twin2dIssue): string {
  return `${issue.code}:${issue.at}:${issue.message}`
}
