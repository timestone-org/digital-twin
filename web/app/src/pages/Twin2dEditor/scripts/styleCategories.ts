/**
 * @fileoverview 节点样式分栏显示名映射工具，供调色板与检查器共用。
 */

// 预置样式分栏的显示名映射
const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  source: '热源',
  vessel: '容器',
  terminal: '末端',
  exchanger: '换热',
  label: '文字',
  circuit: '电路符号',
}

const UNCATEGORIZED = '未分类' // 空分栏的默认显示名

/**
 * 获取节点样式分栏的显示名称。
 * @param category 分栏标识
 */
export function twin2dCategoryLabel(category: string): string {
  if (category === '') return UNCATEGORIZED
  return CATEGORY_LABELS[category] ?? category
}
