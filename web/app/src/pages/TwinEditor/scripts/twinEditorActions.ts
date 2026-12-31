/** @fileoverview 孪生编辑器的文档动作集，处理实体、文件夹与变换的增删改操作。 */
import type { GizmoChange } from '@dt/three-core'
import type { TwinConfig, Vec3 } from '@dt/twin-config'

import {
  addEntity,
  duplicateEntity,
  moveEntity,
  removeEntity,
  updateEntity,
} from './entityOps'
import { addPartsFromNodes } from './bulkParts'
import { inspectorMergeKey } from './inspectorMerge'
import {
  addFolder,
  moveIntoFolder,
  removeFolder,
  removeFromFolder,
  renameFolder,
} from './folderOps'
import { placeOutlineEntity } from './outlinePlacement'
import type { OutlinePlacement } from './outlinePlacement'
import type { TwinDoc } from './twinDoc'
import type { TwinEntityKind, TwinPlaceableKind, TwinSelection } from './types'

/** 孪生编辑器的全部文档操作入口。 */
export interface TwinEditorActions {
  add: (kind: TwinEntityKind, folderId?: string) => void
  place: (placement: OutlinePlacement) => void
  /** 按指定位置新建实体并可选归入文件夹。 */
  addAt: (kind: TwinPlaceableKind, position: Vec3, folderId?: string) => void
  /** 按模型节点名批量创建部件并选中末项。 */
  addParts: (nodeNames: readonly string[]) => void
  remove: (kind: TwinEntityKind, id: string) => void
  duplicate: (kind: TwinEntityKind, id: string) => void
  move: (kind: TwinEntityKind, id: string, delta: number) => void
  /** 更新配置中的单例段。 */
  patchConfig: (patch: Partial<TwinConfig>) => void
  /** 更新检查器字段并按组记录变更。 */
  patchInspector: (patch: Partial<TwinConfig>) => void
  /** 在指定实体集合下新建空文件夹并返回其 id。 */
  addFolder: (kind: TwinEntityKind) => string
  renameFolder: (id: string, name: string) => void
  /** 删除文件夹并释放成员。 */
  removeFolder: (id: string) => void
  moveIntoFolder: (folderId: string, itemId: string) => void
  removeFromFolder: (itemId: string) => void
  /** 新建文件夹并移入指定实体，返回新建夹 id。 */
  addFolderWithItem: (kind: TwinEntityKind, itemId: string) => string
  /** 提交实体变换改动。 */
  transformEntity: (change: GizmoChange) => void
  /** 结束当前连续变换操作。 */
  endTransform: () => void
}

/** 文件夹增删改与成员移动动作集合。 */
type TwinFolderActions = Pick<
  TwinEditorActions,
  | 'addFolder'
  | 'renameFolder'
  | 'removeFolder'
  | 'moveIntoFolder'
  | 'removeFromFolder'
  | 'addFolderWithItem'
>

/**
 * 创建文件夹相关动作集合。
 * @param doc 孪生文档态
 */
function createFolderActions(doc: TwinDoc): TwinFolderActions {
  return {
    addFolder: (kind) => {
      const created = addFolder(doc.config.value, kind)
      doc.commit(created.config)
      return created.id
    },

    renameFolder: (id, name) => {
      doc.commit(renameFolder(doc.config.value, id, name))
    },

    removeFolder: (id) => {
      doc.commit(removeFolder(doc.config.value, id))
    },

    moveIntoFolder: (folderId, itemId) => {
      doc.commit(moveIntoFolder(doc.config.value, folderId, itemId))
    },

    removeFromFolder: (itemId) => {
      doc.commit(removeFromFolder(doc.config.value, itemId))
    },

    addFolderWithItem: (kind, itemId) => {
      const created = addFolder(doc.config.value, kind)
      doc.commit(moveIntoFolder(created.config, created.id, itemId))
      return created.id
    },
  }
}

/**
 * 将手柄变换结果写入配置。
 * @param doc 孪生文档态
 * @param change 手柄回传的改动
 */
function applyTransform(doc: TwinDoc, change: GizmoChange): void {
  const config = doc.config.value
  const list = config[change.kind]
  const patch = {
    position: change.position,
    ...(change.direction === null ? {} : { direction: change.direction }),
    ...(change.rotation === null ? {} : { rotation: change.rotation }),
  }
  doc.commitMerged(
    {
      ...config,
      [change.kind]: list.map((item) =>
        item.id === change.id ? { ...item, ...patch } : item,
      ),
    },
    `gizmo:${change.kind}:${change.id}`,
  )
}

/**
 * 创建孪生编辑器动作集合。
 * @param doc 孪生文档态
 * @param select 选中目标变更回调
 */
export function createTwinEditorActions(
  doc: TwinDoc,
  select: (selection: TwinSelection) => void,
): TwinEditorActions {
  return {
    ...createFolderActions(doc),

    place: (placement) => {
      doc.commit(placeOutlineEntity(doc.config.value, placement))
    },

    ...createAddAction(doc, select),

    addParts: (nodeNames) => {
      const { config, ids } = addPartsFromNodes(doc.config.value, nodeNames)
      if (ids.length === 0) return
      doc.commit(config)
      const last = ids[ids.length - 1]
      if (last !== undefined) select({ kind: 'parts', id: last })
    },

    remove: (kind, id) => {
      doc.commit(removeEntity(doc.config.value, kind, id))
    },

    duplicate: (kind, id) => {
      const result = duplicateEntity(doc.config.value, kind, id)
      if (result.id === null) return
      doc.commit(result.config)
      select({ kind, id: result.id })
    },

    move: (kind, id, delta) => {
      doc.commit(moveEntity(doc.config.value, kind, id, delta))
    },

    patchConfig: (patch) => {
      doc.commit({ ...doc.config.value, ...patch })
    },

    patchInspector: (patch) => {
      const key = inspectorMergeKey(doc.config.value, patch)
      const next = { ...doc.config.value, ...patch }
      if (key === null) doc.commit(next)
      else doc.commitMerged(next, key)
    },

    transformEntity: (change) => applyTransform(doc, change),
    endTransform: () => doc.endMerge(),
  }
}

/**
 * 创建实体添加与定点放置动作。
 * @param doc 孪生文档态
 * @param select 选中目标变更回调
 */
function createAddAction(
  doc: TwinDoc,
  select: (selection: TwinSelection) => void,
): Pick<TwinEditorActions, 'add' | 'addAt'> {
  /**
   * 在指定集合中新增实体，可选归入文件夹并设置初始位置。
   * @param kind 实体集合类型
   * @param folderId 目标文件夹 id
   * @param position 初始世界坐标
   */
  function add(kind: TwinEntityKind, folderId?: string, position?: Vec3): void {
    if (
      folderId !== undefined &&
      !doc.config.value.folders.some(
        (folder) => folder.id === folderId && folder.kind === kind,
      )
    )
      return
    const created = addEntity(doc.config.value, kind)
    const config =
      position === undefined
        ? created.config
        : updateEntity(created.config, kind, created.id, { position })
    doc.commit(
      folderId === undefined
        ? config
        : moveIntoFolder(config, folderId, created.id),
    )
    select({ kind, id: created.id })
  }
  return {
    add: (kind, folderId) => add(kind, folderId),
    addAt: (kind, position, folderId) => add(kind, folderId, position),
  }
}
