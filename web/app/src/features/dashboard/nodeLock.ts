/**
 * @fileoverview 节点锁定状态：存 `configJson.__locked`（双下划线 = schema 外私有键，
 * 随保存、撤销与导入导出自动透传）。祖先锁定时后代同步受保护，画布点击直接透传。
 */
import type { DashboardNodePayload } from '@dt/contracts'

/** 节点锁定标记在 configJson 里的私有键。 */
export const NODE_LOCKED_KEY = '__locked'

const MAX_WALK = 64 // 祖先链遍历护栏，脏数据成环时不死循环

type Lockable = Pick<DashboardNodePayload, 'configJson'>
type LockNode = Pick<DashboardNodePayload, 'id' | 'parentId' | 'configJson'>

/** 节点自身是否显式锁定。 */
export function isNodeLocked(node: Lockable): boolean {
  return node.configJson[NODE_LOCKED_KEY] === true
}

/** 节点自身或任意祖先锁定即视为有效锁定，画布交互应跳过它。 */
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

/** 一次算出全部有效锁定节点的 id 集合（含被锁定容器的后代）。 */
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
 * 切换锁定后的新配置；解锁时删键避免 JSON 留 `false` 噪声。
 * 状态无变化返回 null，调用方据此跳过，避免向撤销栈压空步骤。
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
