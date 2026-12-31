/** @fileoverview 提供 OPC UA 节点属性与值的显示标签、图标及格式化工具。 */

// 节点类别对应的图标名称
const CLASS_ICONS: Record<string, string> = {
  object: 'layout-grid',
  variable: 'activity',
  property: 'table',
  method: 'arrow-right',
}

export const FALLBACK_NODE_ICON = 'activity' // 未匹配类别时的默认图标名

// 节点展示使用的全部图标名集合
export const NODE_ICON_NAMES: readonly string[] = [
  ...new Set([...Object.values(CLASS_ICONS), FALLBACK_NODE_ICON]),
]

/**
 * 返回节点类别对应的图标名称。
 * @param nodeClass 节点类别
 */
export function iconOfClass(nodeClass: string): string {
  return CLASS_ICONS[nodeClass] ?? FALLBACK_NODE_ICON
}

// 节点类别对应的中文名称
const CLASS_LABELS: Record<string, string> = {
  object: '对象',
  variable: '变量',
  property: '属性',
  method: '方法',
}

/**
 * 返回节点类别的中文显示名，未知类别原样返回。
 * @param nodeClass 节点类别
 */
export function classLabel(nodeClass: string): string {
  return CLASS_LABELS[nodeClass] ?? nodeClass
}

// 访问级别位掩码与中文标签映射
const ACCESS_BITS: readonly { bit: number; label: string }[] = [
  { bit: 0b0001, label: '可读' },
  { bit: 0b0010, label: '可写' },
  { bit: 0b0100, label: '可读历史' },
  { bit: 0b1000, label: '可写历史' },
]

/**
 * 将访问级别位掩码转换为中文权限标签列表。
 * @param level 访问级别位掩码
 */
export function accessLabels(level: number): string[] {
  const found = ACCESS_BITS.filter((entry) => (level & entry.bit) !== 0).map(
    (entry) => entry.label,
  )
  return found.length > 0 ? found : ['不可读写']
}

/**
 * 判断访问级别是否包含可写权限。
 * @param level 访问级别位掩码
 */
export function isWritable(level: number): boolean {
  return (level & 0b0010) !== 0
}

/**
 * 将值维度编码转换为中文说明。
 * @param rank 值维度编码
 */
export function valueRankLabel(rank: number): string {
  const named: Record<number, string> = {
    [-3]: '标量或一维数组',
    [-2]: '任意维度',
    [-1]: '标量',
    0: '一维或更高',
    1: '一维数组',
  }
  return named[rank] ?? `${rank} 维数组`
}

/**
 * 将节点值格式化为用于展示的文本。
 * @param value 待展示的节点值
 */
export function displayValue(value: unknown): string {
  if (value === undefined) return '—'
  if (value === null) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value) ?? '—'
}
