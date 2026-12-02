/** @fileoverview 工作流文件夹目录的层级、路径和操作状态。 */

export interface WorkflowFolder {
  id: string
  name: string
  parent_id: string | null
  workflow_count?: number
}

export type WorkflowFolderOperation =
  | { kind: 'create'; parentId: string | null }
  | { kind: 'rename'; folder: WorkflowFolder }
  | { kind: 'remove'; folder: WorkflowFolder }
  | { kind: 'move'; count: number; sourceFolderId?: string | null }

interface WorkflowFolderRow {
  folder: WorkflowFolder
  depth: number
  hasChildren: boolean
}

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

export function indexFolders(
  folders: readonly WorkflowFolder[],
): ReadonlyMap<string, WorkflowFolder> {
  return new Map(folders.map((folder) => [folder.id, folder]))
}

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
