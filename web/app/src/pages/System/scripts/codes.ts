/** @fileoverview 权限码展示排序工具。 */

/**
 * 返回按字典序排列的权限码副本。
 * @param codes 原始权限码列表
 */
export function sortCodes(codes: readonly string[]): string[] {
  return [...codes].sort()
}
