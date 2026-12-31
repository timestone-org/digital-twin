/** @fileoverview 工作流文件夹目录的层级、路径和操作状态。 */

/** 工作流文件夹节点信息。 */
export interface WorkflowFolder {
  id: string
  name: string
  parent_id: string | null
  workflow_count?: number
}

/** 工作流文件夹弹窗的操作类型。 */
export type WorkflowFolderOperation =
  | { kind: 'create'; parentId: string | null }
  | { kind: 'rename'; folder: WorkflowFolder }
  | { kind: 'remove'; folder: WorkflowFolder }
  | { kind: 'move'; count: number; sourceFolderId?: string | null }

/** 展平后的文件夹树行视图数据。 */
interface WorkflowFolderRow {
  folder: WorkflowFolder
  depth: number
  hasChildren: boolean
}

/**
 * 获取指定文件夹从根到自身的祖先路径。
 * @param folders 文件夹索引映射
 * @param id 目标文件夹标识
 */
export function folderPath(
  folders: ReadonlyMap<string, WorkflowFolder>,
  id: string | null,
): WorkflowFolder[] {
  const chain: WorkflowFolder[] = []
  const visited = new Set<string>()
  let cursor = id
  while (cursor !== null && !visited.has(cursor)) {
    const folder = folders.get(cursor)
    if (folder === undefined) break
    chain.push(folder)
    visited.add(cursor)
    cursor = folder.parent_id
  }
  return chain.reverse()
}

/**
 * 按文件夹标识建立只读索引映射。
 * @param folders 文件夹列表
 */
export function indexFolders(
  folders: readonly WorkflowFolder[],
): ReadonlyMap<string, WorkflowFolder> {
  return new Map(folders.map((folder) => [folder.id, folder]))
}

/**
 * 按当前展开状态生成可见的文件夹树行列表。
 * @param folders 文件夹列表
 * @param isExpanded 判断指定文件夹是否展开的回调
 */
export function visibleFolderRows(
  folders: readonly WorkflowFolder[],
  isExpanded: (id: string) => boolean,
): WorkflowFolderRow[] {
  const byParent = new Map<string | null, WorkflowFolder[]>()
  for (const folder of folders) {
    const siblings = byParent.get(folder.parent_id) ?? []
    siblings.push(folder)
    byParent.set(folder.parent_id, siblings)
  }

  const rows: WorkflowFolderRow[] = []
  const roots = byParent.get(null) ?? []
  const pending = roots.map((folder) => ({ folder, depth: 0 })).reverse()
  while (pending.length > 0) {
    const item = pending.pop()
    if (item === undefined) break
    const children = byParent.get(item.folder.id) ?? []
    rows.push({ ...item, hasChildren: children.length > 0 })
    if (children.length === 0 || !isExpanded(item.folder.id)) continue
    const descendants = children.map((folder) => ({
      folder,
      depth: item.depth + 1,
    }))
    for (const child of descendants.reverse()) pending.push(child)
  }
  return rows
}
