/** @fileoverview 路由规则前端匹配预演逻辑，按启用规则顺序计算请求路径与方法的访问判定结果。 */

import type { RouteRule } from '@dt/contracts'

/** 路由规则匹配预演的结果分类。 */
export type MatchOutcome = 'granted' | 'insufficient' | 'no_rule'

/** 路由规则匹配预演的判定结果。 */
export interface MatchResult {
  outcome: MatchOutcome
  rule: RouteRule | null
}

/**
 * 将路径匹配模式编译为正则表达式。
 * @param pattern 路由路径匹配模式
 */
function toRegExp(pattern: string): RegExp {
  let source = ''
  let index = 0
  while (index < pattern.length) {
    const char = pattern[index]
    index += 1
    if (char === '*') {
      source += '.*'
    } else if (char === '?') {
      source += '.'
    } else if (char === '[') {
      const closing = findClassEnd(pattern, index)
      if (closing === -1) {
        source += '\\['
      } else {
        source += compileCharClass(pattern.slice(index, closing))
        index = closing + 1
      }
    } else {
      source += (char ?? '').replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${source}$`)
}

/**
 * 查找字符类表达式的结束位置。
 * @param pattern 完整路径模式
 * @param start 字符类起始下标
 */
function findClassEnd(pattern: string, start: number): number {
  let cursor = start
  if (pattern[cursor] === '!') cursor += 1
  if (pattern[cursor] === ']') cursor += 1
  const found = pattern.indexOf(']', cursor)
  return found
}

/**
 * 编译字符类表达式内容。
 * @param body 字符类内部文本
 */
function compileCharClass(body: string): string {
  const negated = body.startsWith('!')
  const inner = (negated ? body.slice(1) : body)
    .replace(/\\/g, '\\\\')
    .replace(/\^/g, '\\^')
    .replace(/\]/g, '\\]')
  return `[${negated ? '^' : ''}${inner}]`
}

/**
 * 规范化请求路径，去除查询参数、哈希及多余末尾斜杠。
 * @param raw 原始请求路径
 */
export function normalizePath(raw: string): string {
  const path = raw.split('?')[0]?.split('#')[0] ?? ''
  if (path.length > 1 && path.endsWith('/'))
    return path.replace(/\/+$/, '') || '/'
  return path || '/'
}

/**
 * 生成路由规则的判定顺序比较键。
 * @param rule 待排序的路由规则
 */
function sortKey(rule: RouteRule): [number, number, string, string] {
  return [
    -rule.priority,
    -rule.path_pattern.length,
    rule.path_pattern,
    rule.http_method,
  ]
}

/**
 * 按判定优先级比较两条路由规则。
 * @param a 左侧路由规则
 * @param b 右侧路由规则
 */
function compare(a: RouteRule, b: RouteRule): number {
  const left = sortKey(a)
  const right = sortKey(b)
  for (let i = 0; i < left.length; i += 1) {
    const x = left[i] as number | string
    const y = right[i] as number | string
    if (x < y) return -1
    if (x > y) return 1
  }
  return 0
}

/**
 * 在启用规则中查找首条匹配目标路径与方法的规则。
 * @param rules 待匹配的路由规则集合
 * @param path 请求路径
 * @param method HTTP 请求方法
 */
export function findRule(
  rules: readonly RouteRule[],
  path: string,
  method: string,
): RouteRule | null {
  const target = normalizePath(path)
  const upper = method.toUpperCase()
  return (
    [...rules]
      .filter((rule) => rule.is_enabled)
      .sort(compare)
      .find(
        (rule) =>
          (rule.http_method === '*' || rule.http_method === upper) &&
          toRegExp(rule.path_pattern).test(target),
      ) ?? null
  )
}

/**
 * 根据路由规则与持有权限码预演访问判定结果。
 * @param rules 待匹配的路由规则集合
 * @param path 请求路径
 * @param method HTTP 请求方法
 * @param held 调用方持有的权限码集合
 */
export function decide(
  rules: readonly RouteRule[],
  path: string,
  method: string,
  held: ReadonlySet<string>,
): MatchResult {
  const rule = findRule(rules, path, method)
  if (!rule) return { outcome: 'no_rule', rule: null }
  if (rule.permission_codes.length === 0) return { outcome: 'granted', rule }
  const satisfied =
    rule.match_mode === 'any'
      ? rule.permission_codes.some((code) => held.has(code))
      : rule.permission_codes.every((code) => held.has(code))
  return { outcome: satisfied ? 'granted' : 'insufficient', rule }
}
