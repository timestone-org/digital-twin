/** @fileoverview HTTP JSON 样例解析、字段路径校验与点位导入草稿生成。 */
import type { CollectDataType } from '@dt/contracts'
import { COLLECT_POINT_BATCH_MAX } from '@dt/contracts'
import type { Romanize } from './browseTree'
import type { ImportDraft } from './importDrafts'

const MAX_DEPTH = 32 // 样例 JSON 允许的最大嵌套层级
const MAX_SAMPLE_LENGTH = 1_048_576 // 样例 JSON 原文最大字符长度

/** 由 HTTP JSON 样例生成的待导入点位草稿。 */
export interface HttpPointDraft extends ImportDraft {
  preview: string
}

/** HTTP JSON 样例解析结果。 */
export interface HttpSampleResult {
  rows: HttpPointDraft[]
  skippedNulls: number
  unsafeIntegers: number
  error: string | null
}

/**
 * 推断样例标量值对应的采集数据类型。
 * @param value JSON 叶子值
 */
function valueType(value: unknown): CollectDataType | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw new Error('样例数值超出有限数值范围，请让接口使用 JSON 字符串返回')
    if (!Number.isInteger(value)) return 'float'
    return Number.isSafeInteger(value) ? 'int' : 'string'
  }
  if (typeof value === 'boolean') return 'bool'
  if (typeof value === 'string') return 'string'
  return null
}

/**
 * 判断数值是否为超出安全整数范围的整数。
 * @param value 待判断值
 */
function isUnsafeIntegerValue(value: unknown): boolean {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    !Number.isSafeInteger(value)
  )
}

/**
 * 对路径段进行 JSON Pointer 字符转义。
 * @param value 原始路径段
 */
function escapeSegment(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1')
}

const NON_ASCII = /[^\u0020-\u007e]/ // 非 ASCII 可打印字符匹配规则

/**
 * 根据路径段生成候选点位编码。
 * @param parts 字段路径段列表
 * @param order 当前字段序号
 * @param romanize 中文转写函数
 */
function suggestCode(
  parts: readonly string[],
  order: number,
  romanize: Romanize,
): string {
  const code = parts
    .map((part) => (NON_ASCII.test(part) ? romanize(part) || part : part))
    .join('_')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 55)
  return code === ''
    ? `point_${order}`
    : /^[A-Za-z0-9]/.test(code)
      ? code
      : `point_${code}`
}

/**
 * 将单个叶子字段追加到解析结果草稿列表。
 * @param result 样例解析结果累积对象
 * @param parts 当前字段路径段
 * @param value 叶子字段值
 * @param romanize 中文转写函数
 */
function addLeaf(
  result: HttpSampleResult,
  parts: readonly string[],
  value: unknown,
  romanize: Romanize,
): void {
  const fieldType = valueType(value)
  if (fieldType === null) {
    if (value === null) result.skippedNulls += 1
    return
  }
  if (result.rows.length >= COLLECT_POINT_BATCH_MAX)
    throw new Error(
      `一次最多解析 ${COLLECT_POINT_BATCH_MAX} 个字段，请缩小样例响应范围`,
    )
  const isUnsafeInteger = isUnsafeIntegerValue(value)
  if (isUnsafeInteger) result.unsafeIntegers += 1
  const base = suggestCode(parts, result.rows.length + 1, romanize)
  const used = new Set(result.rows.map((row) => row.code))
  let code = base
  for (let suffix = 2; used.has(code); suffix += 1) code = `${base}_${suffix}`
  const address =
    parts.length === 0 ? '$' : `/${parts.map(escapeSegment).join('/')}`
  if (validateHttpPointer(address) !== null)
    throw new Error('JSON 字段路径超过 1024 字符，请缩小字段名长度')
  result.rows.push({
    address,
    name: (parts.at(-1) || '响应值').slice(0, 128),
    code,
    fieldType,
    preview: isUnsafeInteger ? '超出安全整数范围，无法精确预览' : String(value),
  })
}

/**
 * 深度遍历 JSON 值并收集所有叶子字段。
 * @param result 样例解析结果累积对象
 * @param parts 当前字段路径段
 * @param value 当前遍历值
 * @param romanize 中文转写函数
 */
function walk(
  result: HttpSampleResult,
  parts: readonly string[],
  value: unknown,
  romanize: Romanize,
): void {
  if (parts.length > MAX_DEPTH)
    throw new Error(`JSON 层级不能超过 ${MAX_DEPTH} 层`)
  if (Array.isArray(value)) {
    value.forEach((item: unknown, index) =>
      walk(result, [...parts, String(index)], item, romanize),
    )
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value))
      walk(result, [...parts, key], item, romanize)
    return
  }
  addLeaf(result, parts, value, romanize)
}

/**
 * 解析 HTTP JSON 样例并为每个叶子字段生成导入草稿。
 * @param sample JSON 样例原文
 * @param romanize 中文键名转写函数
 */
export function parseHttpSample(
  sample: string,
  romanize: Romanize = () => '',
): HttpSampleResult {
  const result: HttpSampleResult = {
    rows: [],
    skippedNulls: 0,
    unsafeIntegers: 0,
    error: null,
  }
  if (sample.length > MAX_SAMPLE_LENGTH)
    return { ...result, error: '样例 JSON 不能超过 1 MiB' }
  try {
    const value: unknown = JSON.parse(sample)
    walk(result, [], value, romanize)
    return result
  } catch (caught) {
    return {
      ...result,
      rows: [],
      error:
        caught instanceof SyntaxError
          ? '样例不是有效 JSON，请检查格式'
          : caught instanceof Error
            ? caught.message
            : 'JSON 解析失败',
    }
  }
}

/**
 * 校验 HTTP 寻址串是否为合法的 JSON Pointer 或根标记。
 * @param address 待校验寻址串
 */
export function validateHttpPointer(address: string): string | null {
  if (address === '$') return null
  if (
    !address.startsWith('/') ||
    /~(?![01])/.test(address) ||
    address.length > 1024 ||
    address.split('/').length > 65
  )
    return 'HTTP 寻址串应为 JSON Pointer（如 /data/0/value，~0 表示 ~，~1 表示 /）；根标量用 $'
  return null
}
