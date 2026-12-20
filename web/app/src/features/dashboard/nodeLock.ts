/** @fileoverview 节点及其后代的有效锁定状态查询与锁定配置更新。 */
import type { DashboardNodePayload } from '@dt/contracts'

export const NODE_LOCKED_KEY = '__locked' // 节点锁定标记在 configJson 中的私有键

const MAX_WALK = 64 // 祖先链遍历层数上限

/** 可读写锁定标记的节点配置子集。 */
type Lockable = Pick<DashboardNodePayload, 'configJson'>
/** 用于判断有效锁定状态的节点关系子集。 */
type LockNode = Pick<DashboardNodePayload, 'id' | 'parentId' | 'configJson'>

/**
 * 判断节点自身是否已显式锁定。
 * @param node 目标节点
 */
export function isNodeLocked(node: Lockable): boolean {
  return node.configJson[NODE_LOCKED_KEY] === true
}

/**
 * 判断节点自身或任意祖先是否处于锁定状态。
 * @param nodeId 目标节点 ID
 * @param nodes 节点集合
 */
export function isEffectivelyLocked(
  nodeId: string,
  nodes: readonly LockNode[],
): boolean {
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  let cursor = byId.get(nodeId)
  for (let step = 0; cursor !== undefined && step < MAX_WALK; step += 1) {
    if (isNodeLocked(cursor)) return true
    cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId)
  }
  return false
}

/**
 * 计算节点列表中所有处于有效锁定状态的节点 ID 集合。
 * @param nodes 节点集合
 */
export function lockedNodeIdsOf(
  nodes: readonly LockNode[],
): ReadonlySet<string> {
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  const locked = new Set<string>()
  for (const node of nodes) {
    let cursor: LockNode | undefined = node
    for (let step = 0; cursor !== undefined && step < MAX_WALK; step += 1) {
      if (isNodeLocked(cursor)) {
        locked.add(node.id)
        break
      }
      cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId)
    }
  }
  return locked
}

/**
 * 返回更新节点锁定状态后的新配置；解锁时移除标记键，无变化时返回 null。
 * @param node 目标节点
 * @param locked 目标锁定状态
 */
export function configWithLocked(
  node: Lockable,
  locked: boolean,
): Record<string, unknown> | null {
  if (locked === isNodeLocked(node)) return null
  if (!locked) {
    const rest = { ...node.configJson }
    delete rest[NODE_LOCKED_KEY]
    return rest
  }
  return { ...node.configJson, [NODE_LOCKED_KEY]: true }
}
