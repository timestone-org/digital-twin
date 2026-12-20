/** @fileoverview 管理画布右键菜单的开合状态、条目计算与动作派发。 */
import type { ModelingGraph } from '@dt/contracts'
import type { Ref } from 'vue'
import { ref } from 'vue'

import type { MenuAction, MenuGroup } from './menuItems'
import { groupsFor } from './menuItems'
import type { AlignKind } from './nodeLayout'
import { ALIGN_KINDS } from './nodeLayout'
import type { useCanvasActions } from './useCanvasActions'
import type { useCanvasSelection } from './useCanvasSelection'

/** 右键菜单触发目标。 */
export interface MenuTarget {
  nodeId: string | null
  edgeId: string | null
}

/** 右键菜单打开状态。 */
export interface MenuState {
  at: { x: number; y: number }
  on: MenuTarget
  groups: MenuGroup[]
}

/** 右键菜单所需依赖。 */
export interface MenuDeps {
  actions: ReturnType<typeof useCanvasActions>
  selection: ReturnType<typeof useCanvasSelection>
  graph: Ref<ModelingGraph>
  isReadonly: () => boolean
  /** 判断指定节点是否存在可查看结果。 */
  hasResult: (nodeId: string) => boolean
  /** 打开节点重命名弹窗。 */
  onRename: (nodeId: string) => void
  onOpenConfig: (nodeId: string) => void
  onOpenResult: (nodeId: string) => void
}

/**
 * 返回当前平台对应的快捷键修饰键文案。
 * @param platform 平台标识字符串
 */
export function modLabel(platform: string): string {
  return /mac|iphone|ipad|ipod/i.test(platform) ? '⌘' : 'Ctrl'
}

/**
 * 从菜单动作名中解析对齐方式。
 * @param action 菜单动作标识
 */
function alignKindOf(action: MenuAction): AlignKind | null {
  const name = action.startsWith('align:') ? action.slice('align:'.length) : ''
  return ALIGN_KINDS.find((kind) => kind === name) ?? null
}

/**
 * 构建指定位置与目标对应的菜单状态。
 * @param deps 菜单依赖
 * @param at 菜单弹出坐标
 * @param on 右键目标
 */
function stateAt(
  deps: MenuDeps,
  at: { x: number; y: number },
  on: MenuTarget,
): MenuState {
  const nodeId = on.nodeId
  return {
    at,
    on,
    groups: groupsFor({
      nodeId,
      edgeId: on.edgeId,
      selectedCount: deps.selection.selectedNodeIds.value.length,
      hasIncoming:
        nodeId !== null &&
        deps.graph.value.edges.some((edge) => edge.to_node === nodeId),
      hasResult: nodeId !== null && deps.hasResult(nodeId),
      canPaste: deps.actions.canPaste(),
      hasNodes: deps.graph.value.nodes.length > 0,
      isReadonly: deps.isReadonly(),
      mod: modLabel(navigator.platform),
    }),
  }
}

/**
 * 删除菜单目标连线或当前选中项。
 * @param deps 菜单依赖
 * @param on 右键目标
 */
function removeOn(deps: MenuDeps, on: MenuTarget): void {
  if (on.edgeId !== null) return deps.actions.removeEdge(on.edgeId)
  deps.actions.removeSelected()
}

/**
 * 执行针对单个节点的菜单动作。
 * @param deps 菜单依赖
 * @param action 菜单动作标识
 * @param nodeId 目标节点标识
 */
function runOnNode(deps: MenuDeps, action: MenuAction, nodeId: string): void {
  if (action === 'config') deps.onOpenConfig(nodeId)
  if (action === 'result') deps.onOpenResult(nodeId)
  if (action === 'rename') deps.onRename(nodeId)
  if (action === 'disconnect') deps.actions.disconnect(nodeId)
}

/**
 * 执行对齐或分布动作，并返回是否已处理。
 * @param deps 菜单依赖
 * @param action 菜单动作标识
 */
function runArrange(deps: MenuDeps, action: MenuAction): boolean {
  const kind = alignKindOf(action)
  if (kind !== null) {
    deps.actions.align(kind)
    return true
  }
  if (action === 'spread:x') deps.actions.spread('x')
  else if (action === 'spread:y') deps.actions.spread('y')
  else return false
  return true
}

/**
 * 执行剪贴板、选择与画布视口相关动作。
 * @param deps 菜单依赖
 * @param action 菜单动作标识
 */
function runCanvas(deps: MenuDeps, action: MenuAction): void {
  if (action === 'copy') deps.actions.copy()
  if (action === 'duplicate') deps.actions.duplicate()
  if (action === 'paste') deps.actions.paste()
  if (action === 'select-all') deps.actions.selectAll()
  if (action === 'auto-layout') deps.actions.autoLayout()
  if (action === 'fit') deps.actions.fit()
}

/**
 * 将选中的菜单动作派发到对应处理函数。
 * @param deps 菜单依赖
 * @param action 菜单动作标识
 * @param on 右键目标
 */
function dispatch(deps: MenuDeps, action: MenuAction, on: MenuTarget): void {
  if (runArrange(deps, action)) return
  if (on.nodeId !== null) runOnNode(deps, action, on.nodeId)
  runCanvas(deps, action)
  if (action === 'remove') removeOn(deps, on)
}

/**
 * 管理画布右键菜单状态与交互操作。
 * @param deps 菜单依赖
 */
export function useCanvasMenu(deps: MenuDeps) {
  const menu = ref<MenuState | null>(null)

  return {
    menu,
    open: (at: { x: number; y: number }, on: MenuTarget) => {
      if (on.nodeId !== null && !deps.selection.isNodeSelected(on.nodeId))
        deps.selection.select({ kind: 'node', id: on.nodeId })
      menu.value = stateAt(deps, at, on)
    },
    close: () => {
      menu.value = null
    },
    run: (action: MenuAction) => {
      const on = menu.value?.on ?? { nodeId: null, edgeId: null }
      menu.value = null
      dispatch(deps, action, on)
    },
  }
}
