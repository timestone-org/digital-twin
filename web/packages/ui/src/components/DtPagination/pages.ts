/**
 * @fileoverview 分页器取值类型与纯计算工具，包含总页数、条目区间及带省略号的页码序列生成。
 */

const MAX_PLAIN_PAGES = 7 // 不省略时最多直接展示的页码数
const WINDOW = 3 // 省略模式下首尾之间保留的页码数

export const DT_PAGE_SIZE_OPTIONS: readonly number[] = [10, 20, 50, 100] // 每页条数默认选项

/** 分页状态配置。 */
export interface DtPaginationState {
  page: number
  size: number
  total: number
  /** 每页条数可选列表。 */
  sizeOptions?: readonly number[] | undefined
}

/** 页码项描述。 */
export interface DtPageNumberItem {
  kind: 'page'
  page: number
  key: string
}

/** 页码省略号项描述。 */
export interface DtPageGapItem {
  kind: 'gap'
  key: 'gap-start' | 'gap-end'
}

/** 分页条渲染项联合类型。 */
export type DtPageItem = DtPageNumberItem | DtPageGapItem

/** 当前页条目序号区间。 */
export interface DtItemRange {
  from: number
  to: number
}

/**
 * 构造单个页码项。
 * @param page 页码值
 */
function pageItem(page: number): DtPageNumberItem {
  return { kind: 'page', page, key: `p${page}` }
}

/**
 * 生成闭区间内的连续页码项数组。
 * @param from 起始页码
 * @param to 结束页码
 */
function numbers(from: number, to: number): DtPageNumberItem[] {
  const items: DtPageNumberItem[] = []
  for (let page = from; page <= to; page += 1) items.push(pageItem(page))
  return items
}

/**
 * 计算总页数，无数据时至少返回 1。
 * @param total 总条数
 * @param size 每页条数
 */
export function pageCount(total: number, size: number): number {
  if (size <= 0) return 1
  return Math.max(1, Math.ceil(total / size))
}

/**
 * 将页码限制在有效范围内。
 * @param page 输入页码
 * @param count 总页数
 */
export function clampPage(page: number, count: number): number {
  if (!Number.isFinite(page)) return 1
  return Math.min(Math.max(Math.trunc(page), 1), count)
}

/**
 * 计算当前页覆盖的条目序号闭区间，无数据时两端为 0。
 * @param page 当前页码
 * @param size 每页条数
 * @param total 总条数
 */
export function itemRange(
  page: number,
  size: number,
  total: number,
): DtItemRange {
  if (total <= 0) return { from: 0, to: 0 }
  return { from: (page - 1) * size + 1, to: Math.min(page * size, total) }
}

/**
 * 生成带省略号的页码显示序列。
 * @param current 当前页码
 * @param count 总页数
 */
export function buildPageItems(current: number, count: number): DtPageItem[] {
  if (count <= MAX_PLAIN_PAGES) return numbers(1, count)
  let start = Math.max(2, current - 1)
  let end = Math.min(count - 1, current + 1)
  if (current <= WINDOW) {
    start = 2
    end = WINDOW + 1
  } else if (current > count - WINDOW) {
    start = count - WINDOW
    end = count - 1
  }
  const items: DtPageItem[] = [pageItem(1)]
  if (start > 2) items.push({ kind: 'gap', key: 'gap-start' })
  items.push(...numbers(start, end))
  if (end < count - 1) items.push({ kind: 'gap', key: 'gap-end' })
  items.push(pageItem(count))
  return items
}
