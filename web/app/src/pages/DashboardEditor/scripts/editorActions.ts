/**
 * @fileoverview 编辑器节点与数据绑定动作集，将用户操作转换为文档更新与撤销合并键。
 */
import type { BindingPayload, ModuleManifest } from '@dt/contracts'
import type { DesignSize, GetModuleManifest } from '@dt/runtime'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import { isUniformType } from '@/features/dashboard/batchConfig'
import {
  arrayRowCount,
  withPickedPoint,
  withRowRemoved,
} from '@/features/dashboard/bindingSlots'
import type { ConfigPath } from '@/features/dashboard/configPath'
import * as doc from '@/features/dashboard/editorDoc'
import {
  acceptsChildren,
  isPinnedRegion,
  pinnedEdgeOf,
  type PinnedEdge,
} from '@/features/dashboard/moduleLibrary'

/** 编辑器动作集所需的依赖项。 */
export interface EditorActionDeps {
  editor: DashboardEditor
  /** 当前大屏 id；还没加载出来时给 null。 */
  dashboardId: () => string | null
  getManifest: GetModuleManifest
  /** 顶层设计尺寸；钉位模块的几何按它铺满横向。 */
  design: () => DesignSize
}

/** 节点增删、显隐、几何与配置修改动作集合。 */
export interface NodeActions {
  /** 添加模块；钉位模块已存在时返回 false。 */
  addModule: (manifest: ModuleManifest) => boolean
  /** 拖到画布指定落点添加模块；`parentId` 为命中的容器，顶层为 null。 */
  addModuleAt: (
    manifest: ModuleManifest,
    at: { parentId: string | null; x: number; y: number },
  ) => boolean
  removeNode: (nodeId: string) => void
  toggleVisible: (nodeId: string, isVisible: boolean) => void
  /** 批量设置节点显隐状态。 */
  setVisibleBatch: (ids: readonly string[], isVisible: boolean) => void
  /**
   * 修改节点几何属性。
   * @param dimension 面板单维输入时指定修改维度；省略时按整体几何处理
   */
  changeGeometry: (
    nodeId: string,
    geometry: doc.NodeGeometry,
    isContinuous: boolean,
    dimension?: doc.GeometryDimension,
  ) => void
  /** 修改节点配置；多选同类型节点时同步写入全部选中项。 */
  changeConfig: (
    path: ConfigPath,
    value: unknown,
    isContinuous: boolean,
  ) => void
}

/** 节点数据绑定相关动作集合。 */
export interface BindingActions {
  writeBinding: (binding: BindingPayload) => void
  bindSlot: (fieldKey: string) => void
  dropSlot: (fieldKey: string) => void
  addBindingRow: (slotKey: string) => void
  removeBindingRow: (slotKey: string, rowIndex: number) => void
  /** 将选中的点位写入指定绑定字段。 */
  applyPickedPoint: (fieldKey: string, pointKey: string) => void
}

/** 编辑器完整动作集合。 */
export type EditorActions = NodeActions & BindingActions

/**
 * 生成按节点与字段区分的连续输入合并键。
 * @param nodeId 目标节点 id
 * @param field 字段标识
 */
function mergeKeyOf(nodeId: string, field: string): string {
  return `${nodeId}:${field}`
}

/**
 * 获取批量写配置的目标节点 id 列表；不满足同类型多选时返回 null。
 * @param editor 大屏编辑器实例
 */
function batchConfigIds(editor: DashboardEditor): readonly string[] | null {
  const nodes = editor.selectedNodes.value
  if (nodes.length < 2 || !isUniformType(nodes)) return null
  return editor.selectedIds.value
}

/**
 * 解析新增节点的默认父容器 id；当前选中项非容器时返回 null。
 * @param deps 编辑器动作依赖项
 */
function hostOf(deps: EditorActionDeps): string | null {
  const host = deps.editor.selected.value
  if (host === null) return null
  return acceptsChildren(deps.getManifest(host.moduleType)) ? host.id : null
}

/**
 * 对钉位模块施加横向铺满与上下贴边约束，非钉位模块原样返回。
 * @param edge 被钉住的边；null 表示不钉位
 * @param design 顶层设计尺寸
 * @param geometry 待约束的几何信息
 */
function pinGeometry(
  edge: PinnedEdge,
  design: DesignSize,
  geometry: doc.NodeGeometry,
): doc.NodeGeometry {
  if (edge === null) return geometry
  const h = Math.min(geometry.h, design.height)
  return {
    x: 0,
    y: edge === 'bottom' ? Math.max(0, design.height - h) : 0,
    w: design.width,
    h,
  }
}

/**
 * 计算新钉位节点的初始落位几何。
 * @param manifest 模块清单
 * @param design 顶层设计尺寸
 */
function pinnedGeometry(
  manifest: ModuleManifest,
  design: DesignSize,
): doc.NodeGeometry {
  const h = manifest.defaultSize.height
  return pinGeometry(pinnedEdgeOf(manifest), design, {
    x: 0,
    y: 0,
    w: design.width,
    h,
  })
}

/**
 * 插入一个新节点并在成功后选中；钉位单例冲突时返回 false。
 * @param deps 编辑器动作依赖项
 * @param manifest 待添加的模块清单
 * @param at 可选的投放父容器与局部坐标
 */
function insertModule(
  deps: EditorActionDeps,
  manifest: ModuleManifest,
  at: { parentId: string | null; x: number; y: number } | null,
): boolean {
  const dashboardId = deps.dashboardId()
  if (dashboardId === null) return false
  const pinned = isPinnedRegion(manifest)
  if (
    pinned &&
    deps.editor.nodes.value.some(
      (node) => deps.getManifest(node.moduleType)?.region === manifest.region,
    )
  ) {
    return false
  }
  const parentId = pinned ? null : (at?.parentId ?? hostOf(deps))
  let createdId: string | null = null
  deps.editor.apply((nodes) => {
    const created = doc.createNode({
      dashboardId,
      manifest,
      parentId,
      siblingCount: doc.siblingCount(nodes, parentId),
      zIndex: doc.nextZIndex(nodes, parentId),
    })
    createdId = created.id
    const geometry = pinned
      ? pinnedGeometry(manifest, deps.design())
      : at === null
        ? null
        : { x: at.x, y: at.y, w: created.w, h: created.h }
    return doc.setGeometry(
      [...nodes, created],
      created.id,
      geometry ?? { x: created.x, y: created.y, w: created.w, h: created.h },
    )
  })
  if (createdId !== null) deps.editor.select(createdId)
  return true
}

/**
 * 创建节点编辑动作集合。
 * @param deps 编辑器动作依赖项
 */
function createNodeActions(deps: EditorActionDeps): NodeActions {
  const { editor } = deps
  return {
    addModule: (manifest) => insertModule(deps, manifest, null),
    addModuleAt: (manifest, at) => insertModule(deps, manifest, at),
    removeNode: (nodeId) => {
      editor.apply((nodes) => doc.removeSubtree(nodes, nodeId))
      if (editor.selectedId.value === nodeId) editor.select(null)
    },
    toggleVisible: (nodeId, isVisible) => {
      editor.apply((nodes) => doc.setVisible(nodes, nodeId, isVisible))
    },
    setVisibleBatch: (ids, isVisible) => {
      editor.apply((nodes) => doc.setVisibleBatch(nodes, ids, isVisible))
    },
    changeGeometry: (nodeId, geometry, isContinuous, dimension) => {
      const field =
        dimension === undefined ? 'geometry' : `geometry.${dimension}`
      const placed = pinGeometry(
        pinnedEdgeOf(
          deps.getManifest(doc.moduleTypeOf(editor.nodes.value, nodeId)),
        ),
        deps.design(),
        geometry,
      )
      editor.apply(
        (nodes) => doc.setGeometry(nodes, nodeId, placed),
        mergeKeyOf(nodeId, field),
      )
      if (!isContinuous) editor.flush()
    },
    changeConfig: (path, value, isContinuous) =>
      writeConfigIn(deps, path, value, isContinuous),
  }
}

/**
 * 按配置路径写入当前主选中节点或同类型多选节点。
 * @param deps 编辑器动作依赖项
 * @param path 配置路径
 * @param value 新配置值
 * @param isContinuous 是否处于连续输入中
 */
function writeConfigIn(
  deps: EditorActionDeps,
  path: ConfigPath,
  value: unknown,
  isContinuous: boolean,
): void {
  const { editor } = deps
  const node = editor.selected.value
  if (!node) return
  const ids = batchConfigIds(editor)
  if (ids === null) {
    editor.apply(
      (nodes) => doc.setConfigValue(nodes, node.id, path, value),
      isContinuous ? mergeKeyOf(node.id, path.join('.')) : null,
    )
    return
  }
  const fields = deps.getManifest(node.moduleType)?.configSchema
  editor.apply(
    (nodes) => doc.setConfigValueBatch(nodes, ids, path, value, fields),
    isContinuous ? `multi:${path.join('.')}` : null,
  )
}

/**
 * 写入或更新当前选中节点的单条数据绑定。
 * @param deps 编辑器动作依赖项
 * @param binding 绑定载荷
 */
function writeBindingIn(deps: EditorActionDeps, binding: BindingPayload): void {
  const nodeId = deps.editor.selectedId.value
  if (nodeId === null) return
  deps.editor.apply(
    (nodes) => doc.upsertBinding(nodes, nodeId, binding),
    mergeKeyOf(nodeId, `binding:${binding.fieldKey}`),
  )
}

/**
 * 将选中点位写入当前节点的指定绑定字段。
 * @param deps 编辑器动作依赖项
 * @param fieldKey 绑定字段键
 * @param pointKey 点位键
 */
function applyPickedPointIn(
  deps: EditorActionDeps,
  fieldKey: string,
  pointKey: string,
): void {
  const node = deps.editor.selected.value
  const current = node?.bindings.find((item) => item.fieldKey === fieldKey)
  if (current === undefined) return
  writeBindingIn(deps, withPickedPoint(current, pointKey))
}

/**
 * 为数组绑定槽位追加一整行子槽绑定。
 * @param deps 编辑器动作依赖项
 * @param slotKey 数组槽位键
 */
function addBindingRowIn(deps: EditorActionDeps, slotKey: string): void {
  const node = deps.editor.selected.value
  if (node === null) return
  const spec = deps
    .getManifest(node.moduleType)
    ?.bindings.find((item) => item.key === slotKey)
  if (spec === undefined) return
  const index = arrayRowCount(node.bindings, slotKey)
  deps.editor.apply((nodes) =>
    (spec.arrayFields ?? []).reduce(
      (acc, sub) =>
        doc.upsertBinding(
          acc,
          node.id,
          doc.createBinding(node.id, `${slotKey}[${index}].${sub.key}`),
        ),
      [...nodes],
    ),
  )
}

/**
 * 创建数据绑定动作集合。
 * @param deps 编辑器动作依赖项
 */
function createBindingActions(deps: EditorActionDeps): BindingActions {
  const { editor } = deps
  return {
    writeBinding: (binding) => writeBindingIn(deps, binding),
    bindSlot: (fieldKey) => {
      const nodeId = editor.selectedId.value
      if (nodeId === null) return
      editor.apply((nodes) =>
        doc.upsertBinding(nodes, nodeId, doc.createBinding(nodeId, fieldKey)),
      )
    },
    dropSlot: (fieldKey) => {
      const nodeId = editor.selectedId.value
      if (nodeId === null) return
      editor.apply((nodes) => doc.removeBinding(nodes, nodeId, fieldKey))
    },
    addBindingRow: (slotKey) => addBindingRowIn(deps, slotKey),
    removeBindingRow: (slotKey, rowIndex) => {
      const node = editor.selected.value
      if (node === null) return
      editor.apply((nodes) =>
        doc.setBindings(
          nodes,
          node.id,
          withRowRemoved(node.bindings, slotKey, rowIndex),
        ),
      )
    },
    applyPickedPoint: (fieldKey, pointKey) =>
      applyPickedPointIn(deps, fieldKey, pointKey),
  }
}

/**
 * 组装完整的编辑器节点与绑定动作集。
 * @param deps 编辑器动作依赖项
 */
export function createEditorActions(deps: EditorActionDeps): EditorActions {
  return { ...createNodeActions(deps), ...createBindingActions(deps) }
}
