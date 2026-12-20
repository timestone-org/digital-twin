/**
 * @fileoverview 画布右键菜单的动作分发表与当前菜单输入快照构建工具。
 */
import type { Ref } from 'vue'

import type { GetModuleManifest } from '@dt/runtime'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import { layerPositionOf } from '@/features/dashboard/editorDoc'
import { isNodeLocked, lockedNodeIdsOf } from '@/features/dashboard/nodeLock'
import type { ContextMenuAction, ContextMenuInput } from './contextMenuItems'
import type { EditorActions } from './editorActions'
import type { ArrangeActions, PastePoint } from './editorArrange'
import { modLabel } from './shortcuts'

/** 右键菜单动作执行与状态计算所需的外部依赖集合。 */
export interface EditorContextMenuDeps {
  editor: DashboardEditor
  actions: EditorActions
  arrange: ArrangeActions
  /** 取模块清单，用来问「这个节点有没有子编辑器」。 */
  getManifest: GetModuleManifest
  /** 跳进这个节点的子编辑器。 */
  openSubEditor: (nodeId: string) => void
  /** 把节点滚进视口中央，由画布提供。 */
  centerOn: (nodeId: string) => void
  /** 带确认弹窗的整批删除，与 Delete 键同一个出口。 */
  removeSelected: () => void
  /** 切换节点的画布锁定状态，与图层树和顶层胶囊共用。 */
  toggleLock?: (nodeId: string) => void
  /** 从右键重叠图层列表选中目标节点（若已锁定一并解锁）。 */
  selectOverlap?: (nodeId: string) => void
  zoom: Ref<CanvasZoom>
}

/** 一次菜单动作的落点上下文：目标节点与（空白处菜单的）粘贴落点。 */
export interface ContextMenuTarget {
  nodeId: string | null
  pasteAt: PastePoint | null
}

/** 右键菜单动作执行器函数签名。 */
type Runner = (deps: EditorContextMenuDeps, target: ContextMenuTarget) => void

/** 右键菜单动作标识到编辑器动作出口的映射表。 */
export const RUNNERS: Record<ContextMenuAction, Runner> = {
  /**
   * 将当前选中节点置顶。
   * @param deps 菜单依赖集合
   */
  front: (deps) => {
    deps.arrange.bringSelectedToFront()
  },
  /**
   * 将当前选中节点置底。
   * @param deps 菜单依赖集合
   */
  back: (deps) => {
    deps.arrange.sendSelectedToBack()
  },
  /**
   * 将当前选中节点上移一层。
   * @param deps 菜单依赖集合
   */
  forward: (deps) => {
    deps.arrange.bringSelectedForward()
  },
  /**
   * 将当前选中节点下移一层。
   * @param deps 菜单依赖集合
   */
  backward: (deps) => {
    deps.arrange.sendSelectedBackward()
  },
  /**
   * 将画布视口居中定位到目标节点。
   * @param deps 菜单依赖集合
   * @param target 菜单动作目标上下文
   */
  center: (deps, target) => {
    if (target.nodeId !== null) deps.centerOn(target.nodeId)
  },
  /**
   * 复制当前选中节点。
   * @param deps 菜单依赖集合
   */
  copy: (deps) => {
    deps.arrange.copySelected()
  },
  /**
   * 再制当前选中节点。
   * @param deps 菜单依赖集合
   */
  duplicate: (deps) => {
    deps.arrange.duplicateSelected()
  },
  /**
   * 删除当前选中节点。
   * @param deps 菜单依赖集合
   */
  remove: (deps) => {
    deps.removeSelected()
  },
  /**
   * 切换目标节点的显隐状态。
   * @param deps 菜单依赖集合
   * @param target 菜单动作目标上下文
   */
  hide: (deps, target) => {
    if (target.nodeId !== null) {
      deps.actions.toggleVisible(
        target.nodeId,
        !isNodeVisible(deps.editor, target.nodeId),
      )
    }
  },
  /**
   * 切换目标节点的锁定状态。
   * @param deps 菜单依赖集合
   * @param target 菜单动作目标上下文
   */
  'toggle-lock': (deps, target) => {
    if (target.nodeId !== null) deps.toggleLock?.(target.nodeId)
  },
  /**
   * 在目标落点或默认偏移处粘贴剪贴板内容。
   * @param deps 菜单依赖集合
   * @param target 菜单动作目标上下文
   */
  paste: (deps, target) => {
    deps.arrange.pasteClipboard(target.pasteAt ?? undefined)
  },
  /**
   * 选中顶层全部未锁定节点。
   * @param deps 菜单依赖集合
   */
  'select-all': (deps) => {
    deps.arrange.selectAllTop()
  },
  /**
   * 将画布缩放切回适应窗口模式。
   * @param deps 菜单依赖集合
   */
  fit: (deps) => {
    deps.zoom.value = null
  },
  /**
   * 打开目标节点的子编辑器。
   * @param deps 菜单依赖集合
   * @param target 菜单动作目标上下文
   */
  customize: (deps, target) => {
    if (target.nodeId !== null) deps.openSubEditor(target.nodeId)
  },
  /**
   * 清空节点选中并切回选中画布。
   * @param deps 菜单依赖集合
   */
  'select-canvas': (deps) => {
    deps.editor.select(null)
  },
}

/**
 * 读取指定节点清单声明的子编辑器入口文案；未声明时返回空串。
 * @param deps 菜单依赖集合
 * @param nodeId 目标节点 id
 */
function subEditorLabelOf(
  deps: EditorContextMenuDeps,
  nodeId: string | null,
): string {
  if (nodeId === null) return ''
  const node = deps.editor.nodes.value.find((one) => one.id === nodeId)
  if (node === undefined) return ''
  return deps.getManifest(node.moduleType)?.subEditor?.label ?? ''
}

/** 返回当前平台对应的主修饰键展示名称。 */
function platformMod(): string {
  if (typeof navigator === 'undefined') return modLabel('')
  return modLabel(`${navigator.platform} ${navigator.userAgent}`)
}

/**
 * 查询指定节点当前是否可见。
 * @param editor 大屏编辑器实例
 * @param nodeId 目标节点 id
 */
function isNodeVisible(
  editor: DashboardEditor,
  nodeId: string | null,
): boolean {
  if (nodeId === null) return true
  return (
    editor.nodes.value.find((node) => node.id === nodeId)?.isVisible ?? false
  )
}

/**
 * 查询指定节点当前是否处于锁定状态。
 * @param editor 大屏编辑器实例
 * @param nodeId 目标节点 id
 */
function isNodeLockedById(
  editor: DashboardEditor,
  nodeId: string | null,
): boolean {
  if (nodeId === null) return false
  const node = editor.nodes.value.find((item) => item.id === nodeId)
  return node !== undefined && isNodeLocked(node)
}

/**
 * 计算目标节点在同层兄弟中的可上下移动状态。
 * @param editor 大屏编辑器实例
 * @param nodeId 目标节点 id
 */
function layerReach(
  editor: DashboardEditor,
  nodeId: string | null,
): { canForward: boolean; canBackward: boolean } {
  const layer =
    nodeId === null ? null : layerPositionOf(editor.nodes.value, nodeId)
  if (layer === null || layer.index < 0) {
    return { canForward: false, canBackward: false }
  }
  return {
    canForward: layer.index < layer.total - 1,
    canBackward: layer.index > 0,
  }
}

/**
 * 汇总构建右键菜单条目所需的当前编辑状态快照。
 * @param deps 菜单依赖集合
 * @param nodeId 右键落点节点 id；空白处为 null
 */
export function menuInputOf(
  deps: EditorContextMenuDeps,
  nodeId: string | null,
): ContextMenuInput {
  const locked = lockedNodeIdsOf(deps.editor.nodes.value)
  return {
    nodeId,
    isNodeVisible: isNodeVisible(deps.editor, nodeId),
    isNodeLocked: isNodeLockedById(deps.editor, nodeId),
    ...layerReach(deps.editor, nodeId),
    canCopy: deps.arrange.canCopy(),
    canPaste: deps.arrange.canPaste(),
    canSelectAll: deps.editor.nodes.value.some(
      (node) => node.parentId === null && !locked.has(node.id),
    ),
    isFitted: deps.zoom.value === null,
    mod: platformMod(),
    subEditorLabel: subEditorLabelOf(deps, nodeId),
  }
}
