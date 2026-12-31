/** @fileoverview 部件从属关系查询、装配清单构建与详情可达性判定。 */
import type { TwinPart } from './types'

/** 装配清单中的单个节点及其层级位置。 */
export interface TwinAssemblyNode {
  part: TwinPart
  /** 相对于根部件的层级深度，根部件为 0。 */
  depth: number
  /** 是否为同层最后一个节点。 */
  isLast: boolean
}

export const MAX_ASSEMBLY_DEPTH = 4 // 装配层级建议上限

/**
 * 构建部件标识到部件对象的索引映射，重复标识保留先出现的条目。
 * @param parts 归一化后的全部部件
 */
function indexParts(parts: readonly TwinPart[]): Map<string, TwinPart> {
  const byId = new Map<string, TwinPart>()
  for (const part of parts) if (!byId.has(part.id)) byId.set(part.id, part)
  return byId
}

/**
 * 解析部件的实际父级标识；自指或不存在时视作顶层。
 * @param part 当前部件
 * @param byId 部件标识索引表
 */
function resolvedParent(part: TwinPart, byId: Map<string, TwinPart>): string {
  const raw = part.parentId
  if (raw === '' || raw === part.id) return ''
  return byId.has(raw) ? raw : ''
}

/**
 * 按父级标识分组构建直接子件列表。
 * @param parts 归一化后的全部部件
 */
function childIndex(parts: readonly TwinPart[]): Map<string, TwinPart[]> {
  const byId = indexParts(parts)
  const kids = new Map<string, TwinPart[]>()
  for (const part of parts) {
    const key = resolvedParent(part, byId)
    const bucket = kids.get(key)
    if (bucket === undefined) kids.set(key, [part])
    else bucket.push(part)
  }
  return kids
}

/**
 * 获取指定部件的直接子件列表；父级标识为空串时返回顶层部件。
 * @param parts 归一化后的全部部件
 * @param parentId 上级部件标识
 */
export function partChildren(
  parts: readonly TwinPart[],
  parentId: string,
): TwinPart[] {
  return childIndex(parts).get(parentId) ?? []
}

/**
 * 获取指定部件由近及远的祖先链，遇环或悬空引用时停止。
 * @param parts 归一化后的全部部件
 * @param partId 起始部件标识
 */
export function partAncestors(
  parts: readonly TwinPart[],
  partId: string,
): TwinPart[] {
  const byId = indexParts(parts)
  const out: TwinPart[] = []
  const seen = new Set<string>([partId])
  let cursor = byId.get(partId)?.parentId ?? ''
  while (cursor !== '' && !seen.has(cursor)) {
    const parent = byId.get(cursor)
    if (parent === undefined) break
    out.push(parent)
    seen.add(cursor)
    cursor = parent.parentId
  }
  return out
}

/**
 * 判断指定部件沿上级链追溯是否成环。
 * @param parts 归一化后的全部部件
 * @param partId 起始部件标识
 */
export function partOnParentCycle(
  parts: readonly TwinPart[],
  partId: string,
): boolean {
  const byId = indexParts(parts)
  const seen = new Set<string>()
  let cursor = partId
  while (cursor !== '') {
    if (seen.has(cursor)) return true
    seen.add(cursor)
    cursor = byId.get(cursor)?.parentId ?? ''
  }
  return false
}

/**
 * 构建以指定部件为根的装配清单；部件不存在时返回空数组。
 * @param parts 归一化后的全部部件
 * @param rootId 根部件标识
 */
export function partAssembly(
  parts: readonly TwinPart[],
  rootId: string,
): TwinAssemblyNode[] {
  const root = indexParts(parts).get(rootId)
  if (root === undefined) return []
  const kids = childIndex(parts)
  const out: TwinAssemblyNode[] = []
  const seen = new Set<string>()

  /**
   * 展开部件子树并防止环引用重复访问。
   * @param part 当前部件
   * @param depth 当前深度
   * @param isLast 是否为同层最后一项
   */
  const walk = (part: TwinPart, depth: number, isLast: boolean): void => {
    if (seen.has(part.id)) return
    seen.add(part.id)
    out.push({ part, depth, isLast })
    const children = kids.get(part.id) ?? []
    children.forEach((child, index) => {
      walk(child, depth + 1, index === children.length - 1)
    })
  }

  walk(root, 0, true)
  return out
}

/**
 * 判断指定部件的详情是否可通过自身或祖先入口打开。
 * @param parts 归一化后的全部部件
 * @param partId 待判定的部件标识
 * @param linkedParts 通过外部入口可打开详情的部件标识集合
 */
export function partDetailReachable(
  parts: readonly TwinPart[],
  partId: string,
  linkedParts?: ReadonlySet<string>,
): boolean {
  const current = indexParts(parts).get(partId)
  if (!current) return false
  return [current, ...partAncestors(parts, partId)].some(
    (part) => part.click.near === 'detail' || linkedParts?.has(part.id),
  )
}

/**
 * 判断指定部件的后代中是否存在配置了详情字段的部件。
 * @param parts 归一化后的全部部件
 * @param partId 待判定的部件标识
 */
export function hasFieldedDescendant(
  parts: readonly TwinPart[],
  partId: string,
): boolean {
  return partAssembly(parts, partId).some(
    (node) => node.depth > 0 && node.part.detail.fields.length > 0,
  )
}
