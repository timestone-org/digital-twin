/**
 * @fileoverview 用户可配置 CSS 值的安全校验、消毒与变量兜底链拼接工具。
 */
import { trimmedString } from './sanitize'

export const CSS_VALUE_MAX_LEN = 200 // CSS 值最大长度上限

const ACCENT_FALLBACK = 'var(--accent-primary)' // 强调色兜底令牌

const URL_TOKEN = 'url(' // 禁用外链函数前缀
const IMPORT_TOKEN = '@import' // 禁用样式导入指令
const BACKSLASH = '\\' // 禁用转义反斜杠
const CTRL_MAX = 0x1f // ASCII 控制字符上界
const CTRL_DEL = 0x7f // DEL 控制字符码位

const WHITESPACE_RE = /\s+/g // 连续空白字符正则
const BARE_VAR_NAME_RE = /^--[A-Za-z0-9_-]+$/ // 裸自定义属性名正则
const VAR_REF_RE = /^var\(\s*--[A-Za-z0-9_-]+\s*\)$/ // 单参 CSS 变量引用正则

/**
 * 判断字符是否属于控制字符。
 * @param char 待检测的单字符
 */
function isControlChar(char: string): boolean {
  const code = char.charCodeAt(0)
  return code <= CTRL_MAX || code === CTRL_DEL
}

/**
 * 判断已去空白的 CSS 值是否安全可用。
 * @param value 已去除首尾空白的 CSS 值
 */
export function isSafeCssValue(value: string): boolean {
  if (value.length > CSS_VALUE_MAX_LEN) return false
  if (value.includes(BACKSLASH)) return false
  if ([...value].some(isControlChar)) return false
  const condensed = value.replace(WHITESPACE_RE, '').toLowerCase()
  return !condensed.includes(URL_TOKEN) && !condensed.includes(IMPORT_TOKEN)
}

/**
 * 消毒 CSS 值，不合法或为空时回退至默认值。
 * @param raw 原始输入值
 * @param fallback 回退默认值
 */
export function sanitizeCssValue(raw: unknown, fallback: string): string {
  const text = trimmedString(raw)
  if (text === '') return fallback
  return isSafeCssValue(text) ? text : fallback
}

/**
 * 从自定义属性名或单参 var() 引用中提取变量名。
 * @param segment 兜底链片段
 */
function varNameOf(segment: string): string | null {
  if (BARE_VAR_NAME_RE.test(segment)) return segment
  if (!VAR_REF_RE.test(segment)) return null
  return segment
    .slice(segment.indexOf('(') + 1, segment.lastIndexOf(')'))
    .trim()
}

/**
 * 将当前片段连接到现有兜底链前部。
 * @param value 当前候选值或变量引用
 * @param tail 已构建的后续兜底链
 */
function chainLink(value: string, tail: string): string {
  const name = varNameOf(value)
  if (name === null) return value
  return tail === '' ? `var(${name})` : `var(${name}, ${tail})`
}

/**
 * 按优先级将多个候选值拼接为嵌套 var() 兜底链。
 * @param values 按优先级从高到低排列的候选片段
 */
export function cssVarChain(...values: readonly string[]): string {
  return values
    .map((value) => value.trim())
    .filter((value) => value !== '')
    .reduceRight((tail, value) => chainLink(value, tail), '')
}

/**
 * 合成节点、样式与全局默认之间的强调色兜底链。
 * @param nodeAccent 节点级强调色
 * @param styleAccent 样式级强调色
 */
export function resolveAccent(nodeAccent: string, styleAccent: string): string {
  return cssVarChain(
    sanitizeCssValue(nodeAccent, ''),
    sanitizeCssValue(styleAccent, ''),
    ACCENT_FALLBACK,
  )
}
