/** @fileoverview Markdown 源位置标记，保留流式追加时的渲染身份。 */
import { keyedList } from '../../shared/listKeys'

const SOURCE_OFFSET = Symbol()

/** 保留解析结果的数据形状，仅在渲染时读取源码位置。 */
export function atSource<T extends object>(item: T, offset: number): T {
  Object.defineProperty(item, SOURCE_OFFSET, { value: offset })
  return item
}

function identifyNode(item: object): string {
  const offset = SOURCE_OFFSET in item ? item[SOURCE_OFFSET] : undefined
  if (typeof offset !== 'number') return `content:${JSON.stringify(item)}`
  const kind = 'kind' in item && typeof item.kind === 'string' ? item.kind : ''
  return `source:${String(offset)}:${kind}`
}

/** 从解析位置生成键，外部传入的块由内容标识。 */
export function markdownRows<T extends object>(
  items: readonly T[],
): { item: T; key: string }[] {
  return keyedList(items, identifyNode)
}
