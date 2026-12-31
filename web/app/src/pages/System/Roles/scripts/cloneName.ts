/**
 * @fileoverview 克隆角色时的默认名称建议工具。
 */

/**
 * 基于源角色名称生成不与现有名称冲突的克隆名称建议。
 * @param base 源角色名称
 * @param existing 当前已存在的角色名称列表
 */
export function suggestCloneName(
  base: string,
  existing: readonly string[],
): string {
  const taken = new Set(existing)
  if (!taken.has(`${base}_copy`)) return `${base}_copy`
  let ordinal = 2
  while (taken.has(`${base}_copy${ordinal}`)) ordinal += 1
  return `${base}_copy${ordinal}`
}
