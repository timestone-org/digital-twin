/** @fileoverview 绑定清单的筛选条件与有界读取窗口。 */

const MAX_ROWS = 20 // 单次查询允许返回的最大行数

/**
 * 读取可选的只读节点标识参数；空白或缺失表示全部节点。
 * @param args 原始查询参数
 */
export function optionalReadNodeId(
  args: Readonly<Record<string, unknown>>,
): string | null {
  const value = args.node_id
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new Error('node_id 必须是字符串或 null')
  return value.trim() === '' ? null : value
}

/** 绑定报告的筛选与分页查询参数。 */
export interface BindingReportQuery {
  slotKey: string
  entityId: string
  keyword: string
  offset: number
  limit: number
}

/**
 * 解析并校验绑定报告查询参数。
 * @param args 原始查询参数
 */
export function bindingReportQuery(
  args: Readonly<Record<string, unknown>>,
): BindingReportQuery {
  return {
    slotKey: textArg(args, 'slot_key'),
    entityId: textArg(args, 'entity_id'),
    keyword: textArg(args, 'keyword').toLocaleLowerCase(),
    offset: integerArg(args, 'offset', 0, Number.MAX_SAFE_INTEGER),
    limit: integerArg(args, 'limit', MAX_ROWS, MAX_ROWS),
  }
}

/**
 * 读取并去除首尾空白的可选字符串参数。
 * @param args 原始参数对象
 * @param key 参数名
 */
function textArg(args: Readonly<Record<string, unknown>>, key: string): string {
  const value = args[key]
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error(`${key} 必须是字符串`)
  return value.trim()
}

/**
 * 读取并校验有界整数参数。
 * @param args 原始参数对象
 * @param key 参数名
 * @param fallback 参数缺失时的默认值
 * @param maximum 允许的最大值
 */
function integerArg(
  args: Readonly<Record<string, unknown>>,
  key: string,
  fallback: number,
  maximum: number,
): number {
  const value = args[key] === undefined ? fallback : args[key]
  const minimum = key === 'offset' ? 0 : 1
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new Error(
      `${key} 必须是 ${String(minimum)} 到 ${String(maximum)} 的整数`,
    )
  }
  return value
}
