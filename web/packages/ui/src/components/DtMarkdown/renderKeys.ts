/** @fileoverview Markdown 节点源位置标记，用于保留列表渲染时的稳定身份键。 */
import { keyedList } from '../../shared/listKeys'

const SOURCE_OFFSET = Symbol() // 存储节点源码偏移量的内部符号

/**
 * 为解析节点附加源码偏移位置并保持原有数据形状。
 * @param item 解析结果节点
 * @param offset 源码偏移量
 */
export function atSource<T extends object>(item: T, offset: number): T {
  Object.defineProperty(item, SOURCE_OFFSET, { value: offset })
  return item
}

/**
 * 生成单个节点的稳定标识键。
 * @param item 待标识节点
 */
function identifyNode(item: object): string {
  const offset = SOURCE_OFFSET in item ? item[SOURCE_OFFSET] : undefined
  if (typeof offset !== 'number') return `content:${JSON.stringify(item)}`
  const kind = 'kind' in item && typeof item.kind === 'string' ? item.kind : ''
  return `source:${String(offset)}:${kind}`
}

/**
 * 为节点列表附加稳定的渲染键。
 * @param items 节点列表
 */
export function markdownRows<T extends object>(
  items: readonly T[],
): { item: T; key: string }[] {
  return keyedList(items, identifyNode)
}
