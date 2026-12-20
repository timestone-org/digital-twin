/** @fileoverview 孪生工具列表的过滤、分页与续查元数据。 */
import type { AssistantToolCall } from '@dt/contracts'

const MAX_ITEMS = 20 // 单页最多返回的条目数

/**
 * 按关键字过滤条目并返回指定页的数据及分页元数据。
 * @param items 待过滤与分页的条目列表
 * @param call 工具调用请求
 */
export function pageItems<T extends { id: string; name: string }>(
  items: readonly T[],
  call: AssistantToolCall,
) {
  const page = integerArg(call, 'page', 1, Number.MAX_SAFE_INTEGER)
  const limit = integerArg(call, 'limit', MAX_ITEMS, MAX_ITEMS)
  const given = call.arguments['keyword']
  if (given !== undefined && typeof given !== 'string')
    throw new Error('keyword 必须是字符串')
  const keyword =
    typeof given === 'string' ? given.trim().toLocaleLowerCase() : ''
  const matched = items.filter((item) =>
    `${item.id} ${item.name}`.toLocaleLowerCase().includes(keyword),
  )
  const offset = (page - 1) * limit
  const hasMore = offset + limit < matched.length
  return {
    items: matched.slice(offset, offset + limit),
    metadata: {
      page,
      limit,
      total: matched.length,
      has_more: hasMore,
      next_page: hasMore ? page + 1 : null,
      is_truncated: hasMore,
    },
  }
}

/**
 * 读取并校验正整数参数，缺省时使用默认值。
 * @param call 工具调用请求
 * @param key 参数名称
 * @param fallback 缺失时的默认值
 * @param maximum 允许的最大值
 */
function integerArg(
  call: AssistantToolCall,
  key: string,
  fallback: number,
  maximum: number,
): number {
  const given = call.arguments[key]
  const value = given === undefined ? fallback : given
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > maximum
  )
    throw new Error(`${key} 必须是 1 到 ${String(maximum)} 的整数`)
  return value
}
