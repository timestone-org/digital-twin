/** @fileoverview 将画布与图层树交互事件转换为编辑器状态变更与节点编排操作。 */
import type { ModuleManifest } from '@dt/contracts'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import { configWithLabel } from '@/features/dashboard/nodeLabel'
import { configWithLocked, isNodeLocked } from '@/features/dashboard/nodeLock'
import type { NodeGeometry } from '@/features/dashboard/editorDoc'
import * as doc from '@/features/dashboard/editorDoc'
import type { EditorActions } from './editorActions'
import type { ArrangeActions } from './editorArrange'

/** 画布与图层树事件处理器依赖。 */
export interface EditorSurfaceDeps {
  editor: DashboardEditor
  actions: EditorActions
  arrange: ArrangeActions
  getManifest: (moduleType: string) => ModuleManifest | undefined
  /** 操作被约束拒绝时的提示回调。 */
  onRejected: (message: string) => void
}

/** 画布与图层树共用的交互事件处理接口。 */
export interface EditorSurface {
  onSelect: (nodeId: string | null, additive: boolean) => void
  onMarquee: (ids: readonly string[], additive: boolean) => void
  onChangeBatch: (
    changes: ReadonlyMap<string, NodeGeometry>,
    isContinuous: boolean,
  ) => void
  onDropNode: (
    nodeId: string,
    parentId: string | null,
    geometry: NodeGeometry,
  ) => void
  onAddAt: (
    moduleType: string,
    at: { parentId: string | null; x: number; y: number },
  ) => void
  onRename: (nodeId: string, name: string) => void
  onToggleLock: (nodeId: string) => void
  onSelectOverlap: (nodeId: string) => void
  onMove: (nodeId: string, parentId: string | null, at?: number) => void
  onFront: (nodeId: string) => void
  onBack: (nodeId: string) => void
  onForward: (nodeId: string) => void
  onBackward: (nodeId: string) => void
}

/**
 * 创建画布区域的选中、框选、批量几何与拖放事件处理器。
 * @param deps 事件处理器依赖
 */
function canvasHandlers(
  deps: EditorSurfaceDeps,
): Pick<
  EditorSurface,
  'onSelect' | 'onMarquee' | 'onChangeBatch' | 'onDropNode'
> {
  const { editor, arrange } = deps

  return {
    onSelect: (nodeId, additive) => {
      if (nodeId === null) {
        editor.select(null)
        return
      }
      if (additive) editor.toggleSelect(nodeId)
      else editor.select(nodeId)
    },
    onMarquee: (ids, additive) => {
      editor.setSelection(
        additive ? [...editor.selectedIds.value, ...ids] : ids,
      )
    },
    onChangeBatch: (changes, isContinuous) => {
      arrange.changeGeometryBatch(changes, isContinuous)
    },
    onDropNode: (nodeId, parentId, geometry) => {
      editor.apply((nodes) =>
        doc.setGeometry(
          doc.moveNode(nodes, nodeId, parentId),
          nodeId,
          geometry,
        ),
      )
    },
  }
}

/**
 * 创建图层树与模块落位的新增、改名、锁定、换父及层序事件处理器。
 * @param deps 事件处理器依赖
 */
function treeHandlers(
  deps: EditorSurfaceDeps,
): Pick<
  EditorSurface,
  | 'onAddAt'
  | 'onRename'
  | 'onToggleLock'
  | 'onSelectOverlap'
  | 'onMove'
  | 'onFront'
  | 'onBack'
  | 'onForward'
  | 'onBackward'
> {
  const { editor, actions, arrange } = deps

  return {
    onAddAt: (moduleType, at) => {
      const manifest = deps.getManifest(moduleType)
      if (manifest === undefined) return
      if (!actions.addModuleAt(manifest, at)) {
        deps.onRejected('每张大屏最多添加一个此类固定位置模块')
      }
    },
    onRename: (nodeId, name) => {
      const node = editor.nodes.value.find((item) => item.id === nodeId)
      if (node === undefined) return
      const next = configWithLabel(node, name)
      if (next !== null) {
        editor.apply((nodes) => doc.setConfig(nodes, nodeId, next))
      }
    },
    onToggleLock: (nodeId) => {
      const node = editor.nodes.value.find((item) => item.id === nodeId)
      if (node === undefined) return
      const nextLocked = !isNodeLocked(node)
      const nextConfig = configWithLocked(node, nextLocked)
      if (nextConfig === null) return
      editor.apply((nodes) => doc.setConfig(nodes, nodeId, nextConfig))
      if (nextLocked) {
        const blocked = new Set(doc.subtreeIds(editor.nodes.value, nodeId))
        const remaining = editor.selectedIds.value.filter(
          (id) => !blocked.has(id),
        )
        if (remaining.length !== editor.selectedIds.value.length) {
          editor.setSelection(remaining)
        }
      }
    },
    onSelectOverlap: (nodeId) => {
      const nodes = editor.nodes.value
      const byId = new Map(nodes.map((item) => [item.id, item] as const))
      const lockedChain: string[] = []
      const seen = new Set<string>()
      let cursor = byId.get(nodeId)
      while (cursor !== undefined && !seen.has(cursor.id)) {
        seen.add(cursor.id)
        if (isNodeLocked(cursor)) lockedChain.push(cursor.id)
        cursor =
          cursor.parentId === null ? undefined : byId.get(cursor.parentId)
      }
      if (lockedChain.length > 0) {
        editor.apply((current) =>
          lockedChain.reduce(
            (acc, id) => {
              const target = acc.find((item) => item.id === id)
              const unlocked =
                target === undefined ? null : configWithLocked(target, false)
              return unlocked === null ? acc : doc.setConfig(acc, id, unlocked)
            },
            [...current],
          ),
        )
      }
      editor.select(nodeId)
    },
    onMove: (nodeId, parentId, at) => {
      arrange.moveNode(nodeId, parentId, at)
    },
    onFront: (nodeId) => {
      editor.apply((nodes) => doc.bringToFront(nodes, nodeId))
    },
    onBack: (nodeId) => {
      editor.apply((nodes) => doc.sendToBack(nodes, nodeId))
    },
    onForward: (nodeId) => {
      editor.apply((nodes) => doc.bringForward(nodes, nodeId))
    },
    onBackward: (nodeId) => {
      editor.apply((nodes) => doc.sendBackward(nodes, nodeId))
    },
  }
}

/**
 * 组合并返回画布与图层树的完整交互事件处理器集合。
 * @param deps 事件处理器依赖
 */
export function createEditorSurface(deps: EditorSurfaceDeps): EditorSurface {
  return { ...canvasHandlers(deps), ...treeHandlers(deps) }
}
