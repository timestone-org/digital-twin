/**
 * @fileoverview 权限码集合判定工具，仅用于前端展示与交互控制，不替代服务端鉴权。
 */

/**
 * 判断是否持有全部所需权限码；所需权限为空时视为满足。
 * @param held 当前持有的权限码集合
 * @param required 需要校验的权限码列表
 */
export function hasAll(
  held: ReadonlySet<string>,
  required: readonly string[],
): boolean {
  return required.every((code) => held.has(code))
}

/**
 * 判断是否持有其中任意一个所需权限码；所需权限为空时视为不满足。
 * @param held 当前持有的权限码集合
 * @param required 需要校验的权限码列表
 */
export function hasAny(
  held: ReadonlySet<string>,
  required: readonly string[],
): boolean {
  return required.some((code) => held.has(code))
}

/**
 * 按指定匹配模式判定是否允许访问；所需权限为空时视为允许。
 * @param held 当前持有的权限码集合
 * @param required 需要校验的权限码列表
 * @param mode 匹配模式，'all' 要求全部满足，'any' 要求任一满足
 */
export function isAllowed(
  held: ReadonlySet<string>,
  required: readonly string[],
  mode: 'all' | 'any' = 'all',
): boolean {
  if (required.length === 0) return true
  return mode === 'any' ? hasAny(held, required) : hasAll(held, required)
}
