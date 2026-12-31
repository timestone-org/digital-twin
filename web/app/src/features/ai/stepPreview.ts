/** @fileoverview 生成助手步骤的有界预览文本、一行概要与标准步骤标题。 */

export const MAX_VALUE_CHARS = 200 // 单个入参值最大字符数
export const MAX_KEYS = 20 // 单步最多展示的字段或行数
export const MAX_OUTPUT_CHARS = 1_500 // 产出预览最大字符数

const ELLIPSIS = '…' // 截断省略符
const IMAGE_PREFIX = 'data:image/' // 内嵌图片前缀
const MAX_SUMMARY_CHARS = 80 // 折叠概要最大字符数
const MAX_DISPLAY_DEPTH = 3 // 结构化预览最大展开深度
// 优先排在前部的元信息字段集合
const PRIORITY_FIELDS = new Set([
  'metadata',
  'pagination',
  'warnings',
  'warning',
  'total',
  'has_more',
  'next_page',
  'next_cursor',
  'is_stale',
  'errors',
  'error',
])

/**
 * 判断工具产出是否为内嵌图片。
 * @param given 工具产出
 */
export function isImageOutput(given: unknown): given is string {
  return typeof given === 'string' && given.startsWith(IMAGE_PREFIX)
}

/**
 * 将原始入参转换为有界键值预览表；无可用入参返回 null。
 * @param given 原始入参
 */
export function inputPreview(given: unknown): Record<string, string> | null {
  const body = asObject(given)
  if (body === null) return null
  const keys = Object.keys(body)
  if (keys.length === 0) return null
  const flat: Record<string, string> = {}
  for (const key of keys.slice(0, MAX_KEYS)) {
    flat[key] = clamped(asText(body[key]), MAX_VALUE_CHARS)
  }
  if (keys.length > MAX_KEYS) {
    flat[ELLIPSIS] = `另有 ${keys.length - MAX_KEYS} 项未摊开`
  }
  return flat
}

/**
 * 将工具产出转换为有界文本预览；无文本产出或为图片时返回 null。
 * @param given 工具产出
 */
export function outputPreview(given: unknown): string | null {
  const text = outputText(given)
  return text === null ? null : clamped(text, MAX_OUTPUT_CHARS)
}

/**
 * 基于完整工具产出生成展示正文与折叠概要。
 * @param given 完整工具产出
 */
export function outputDisplay(given: unknown): {
  displayOutput?: string
  displaySummary?: string
} {
  const text = outputText(given, true)
  if (text === null) return {}
  const displayOutput = toolOutputPreview(text)
  const displaySummary = toolOutputSummary(text)
  return {
    ...(displayOutput === null ? {} : { displayOutput }),
    ...(displaySummary === null ? {} : { displaySummary }),
  }
}

/**
 * 提取工具产出的可展示文本；为空或图片时返回 null。
 * @param given 工具产出
 * @param keepSiblingFields 存在同级字段时是否保留外层对象
 */
function outputText(given: unknown, keepSiblingFields = false): string | null {
  if (given === undefined || given === null || isImageOutput(given)) return null
  const text = asText(displayBody(given, keepSiblingFields))
  return text === '' ? null : text
}

/**
 * 提取工具产出对象中的正文内容。
 * @param given 工具产出
 * @param keepSiblingFields 存在同级字段时是否保留外层对象
 */
function displayBody(given: unknown, keepSiblingFields: boolean): unknown {
  const object = asObject(given)
  if (object === null || typeof object.body !== 'string') return given
  if (keepSiblingFields && Object.keys(object).length !== 1) return given
  return object.body
}

/**
 * 将步骤产出文本格式化为可读预览。
 * @param given 步骤产出文本
 */
export function toolOutputPreview(given: string | undefined): string | null {
  if (given === undefined || given.trim() === '' || isImageOutput(given))
    return null
  const parsed = parsedOutput(given)
  if (!parsed.isJson) return displayClamped(given, true)
  return displayClamped(displayValue(parsed.value, '', 0).join('\n'), false)
}

/**
 * 按预览长度上限截断展示文本并附加提示。
 * @param text 原始展示文本
 * @param completeLines 是否优先在行边界截断
 */
function displayClamped(text: string, completeLines: boolean): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text
  const boundary = text.lastIndexOf('\n', MAX_OUTPUT_CHARS)
  const isTableRow = text.slice(boundary + 1).startsWith('| ')
  const prefix = text.slice(
    0,
    (completeLines || isTableRow) && boundary > 0 ? boundary : MAX_OUTPUT_CHARS,
  )
  return `${prefix}\n\n…（另有内容未展示，产出预览已截断）`
}

/**
 * 提取折叠步骤的一行概要。
 * @param given 步骤产出文本
 */
export function toolOutputSummary(given: string | undefined): string | null {
  if (given === undefined || given === '') return null
  const parsed = parsedOutput(given)
  const rows = resultRows(parsed.value)
  if (parsed.isJson && rows !== null) return `返回 ${rows.length} 条结果`
  const first = (toolOutputPreview(given) ?? '')
    .split('\n')
    .find((line) => line.trim() !== '')
    ?.replace(/^[-#>\s]+/, '')
    .replaceAll('`', '')
  if (!first) return null
  return first.length <= MAX_SUMMARY_CHARS
    ? first
    : `${first.slice(0, MAX_SUMMARY_CHARS)}…`
}

/**
 * 尝试将文本解析为 JSON 值。
 * @param text 待解析文本
 */
function parsedOutput(text: string): { isJson: boolean; value: unknown } {
  try {
    const value: unknown = JSON.parse(text)
    return { isJson: true, value }
  } catch {
    return { isJson: false, value: text }
  }
}

/**
 * 提取结果集数组；不包含数组结果时返回 null。
 * @param value 解析后的产出值
 */
function resultRows(value: unknown): unknown[] | null {
  if (Array.isArray(value)) {
    const rows: unknown[] = value
    return rows
  }
  const object = asObject(value)
  if (object === null || !Array.isArray(object.items)) return null
  const rows: unknown[] = object.items
  return rows
}

/**
 * 将结构化值格式化为可读的多行文本。
 * @param value 待格式化的值
 * @param path 当前字段路径
 * @param depth 当前嵌套深度
 */
function displayValue(value: unknown, path: string, depth: number): string[] {
  if (Array.isArray(value)) return displayRows(value, path, depth)
  const object = asObject(value)
  if (object === null || depth >= MAX_DISPLAY_DEPTH) {
    return [
      path === '' ? displayText(value) : `- \`${path}\`: ${displayText(value)}`,
    ]
  }
  const entries = Object.entries(object).sort(
    ([left, leftValue], [right, rightValue]) =>
      displayOrder(left, leftValue) - displayOrder(right, rightValue),
  )
  if (entries.length === 0)
    return [path === '' ? '返回空对象' : `- \`${path}\`: {}`]
  const lines = entries
    .slice(0, MAX_KEYS)
    .flatMap(([key, item]) =>
      displayValue(item, path === '' ? key : `${path}.${key}`, depth + 1),
    )
  if (entries.length > MAX_KEYS)
    lines.push(`…（另有 ${entries.length - MAX_KEYS} 个字段未展示）`)
  return lines
}

/**
 * 计算字段在预览输出中的排序权重。
 * @param key 字段名
 * @param value 字段值
 */
function displayOrder(key: string, value: unknown): number {
  if (PRIORITY_FIELDS.has(key)) return -1
  if (Array.isArray(value)) return 2
  return asObject(value) === null ? 0 : 1
}

/**
 * 将数组结果格式化为可读列表或表格行。
 * @param rows 数组条目
 * @param path 当前字段路径
 * @param depth 当前嵌套深度
 */
function displayRows(rows: unknown[], path: string, depth: number): string[] {
  const heading =
    path === '' ? `返回 ${rows.length} 条结果` : `${path}: ${rows.length} 条`
  if (rows.length === 0) return [heading]
  const shown = rows.slice(0, MAX_KEYS)
  const table = rowsTable(shown)
  const lines =
    table ??
    shown.flatMap((row, at) =>
      displayValue(row, `${path || '结果'}[${at + 1}]`, depth + 1),
    )
  if (rows.length > shown.length)
    lines.push(`…（另有 ${rows.length - shown.length} 条未展示）`)
  return [heading, '', ...lines, '']
}

/**
 * 在条目结构一致且为标量字段时生成 Markdown 表格行。
 * @param rows 数组条目
 */
function rowsTable(rows: unknown[]): string[] | null {
  const objects = rows.map(asObject)
  const first = objects[0]
  if (first === undefined || first === null) return null
  const keys = Object.keys(first)
  if (keys.length === 0 || keys.length > MAX_KEYS) return null
  if (!objects.every((row) => matchingRow(row, keys))) return null
  const values = objects.map((row) =>
    keys.map((key) => displayText(row?.[key])),
  )
  if ([keys, ...values].flat().some((cell) => /[|\r\n]/.test(cell))) return null
  return [
    `| ${keys.map(displayText).join(' | ')} |`,
    `| ${keys.map(() => '---').join(' | ')} |`,
    ...values.map((row) => `| ${row.join(' | ')} |`),
  ]
}

/**
 * 将值格式化为适合 Markdown 展示的单段文本。
 * @param value 待格式化的值
 */
function displayText(value: unknown): string {
  const text = asText(value)
  return /[*_~[\]]/.test(text) && !/[`\r\n]/.test(text) ? `\`${text}\`` : text
}

/**
 * 判断对象行是否与给定键集合匹配且全部为标量值。
 * @param row 待检查的对象行
 * @param keys 基准键集合
 */
function matchingRow(
  row: Record<string, unknown> | null,
  keys: string[],
): boolean {
  return (
    row !== null &&
    Object.keys(row).length === keys.length &&
    keys.every(
      (key) =>
        key in row && (row[key] === null || typeof row[key] !== 'object'),
    )
  )
}

/**
 * 将未知值复制为普通对象；非普通对象返回 null。
 * @param given 待转换的值
 */
function asObject(given: unknown): Record<string, unknown> | null {
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    return null
  }
  return { ...given }
}

/**
 * 将任意值转为文本；无法序列化时返回占位提示。
 * @param value 待转换的值
 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return '（无法展开此值）'
  }
}

/**
 * 将文本截断到指定长度上限并附加长度说明。
 * @param text 原始文本
 * @param limit 字符数上限
 */
function clamped(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}${ELLIPSIS}（共 ${text.length} 字，已截断）`
}

/**
 * 生成客户端工具步骤的展示标题。
 * @param name 工具名
 * @param state 步骤终态
 */
export function clientStepTitle(
  name: string,
  state: 'succeeded' | 'failed' | 'aborted',
): string {
  if (state === 'failed') return `${name} 没做成`
  if (state === 'aborted') return `${name} 停下了`
  return `${name} 做完了`
}
