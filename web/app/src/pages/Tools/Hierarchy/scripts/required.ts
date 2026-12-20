/** @fileoverview 已校验图内部的关联完整性断言工具。 */

/**
 * 断言内部关联值存在，缺失时抛出错误。
 * @param value 待检查的值
 */
export function required<T>(value: T | undefined | null): T {
  if (value === undefined || value === null)
    throw new Error('图内部关联缺失，请重新生成')
  return value
}
