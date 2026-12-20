/**
 * @fileoverview 管理画布右键菜单的位置、目标节点与选项状态，并将菜单选择分发至对应编辑器动作。
 */
import { computed, ref, type ComputedRef } from 'vue'

import {
  contextMenuGroups,
  type ContextMenuAction,
  type ContextMenuGroup,
} from './contextMenuItems'
import {
  RUNNERS,
  menuInputOf,
  type EditorContextMenuDeps,
} from './contextMenuRunners'
import type { PastePoint } from './editorArrange'

export type { EditorContextMenuDeps } from './contextMenuRunners'

/** 右键落点处的重叠图层选项。 */
export interface OverlappingLayerOption {
  nodeId: string
  label: string
  isSelected: boolean
  isLocked: boolean
}

/** 打开右键菜单的坐标与上下文参数。 */
export interface ContextMenuOpenAt {
  x: number
  y: number
  pasteAt?: PastePoint | null
  overlapping?: readonly OverlappingLayerOption[]
}

/** 当前打开的右键菜单完整状态。 */
export interface ContextMenuState {
  at: { x: number; y: number }
  nodeId: string | null
  groups: readonly ContextMenuGroup[]
  overlapping?: readonly OverlappingLayerOption[]
}

/** 右键菜单的状态与控制接口。 */
export interface EditorContextMenu {
  state: ComputedRef<ContextMenuState | null>
  open: (at: ContextMenuOpenAt, nodeId: string | null) => void
  close: () => void
  /** 执行指定菜单动作并收起菜单。 */
  run: (action: ContextMenuAction) => void
  /** 精准选中重叠图层列表中的指定节点。 */
  pickOverlap: (nodeId: string) => void
}

/**
 * 创建画布右键菜单状态与动作分发器。
 * @param deps 编辑器、排布动作与画布回调依赖
 */
export function useEditorContextMenu(
  deps: EditorContextMenuDeps,
): EditorContextMenu {
  const at = ref<{ x: number; y: number } | null>(null)
  const nodeId = ref<string | null>(null)
  const pasteAt = ref<PastePoint | null>(null)
  const overlapping = ref<readonly OverlappingLayerOption[]>([])

  const state = computed<ContextMenuState | null>(() => {
    const point = at.value
    if (point === null) return null
    const target = nodeId.value
    return {
      at: point,
      nodeId: target,
      groups: contextMenuGroups(menuInputOf(deps, target)),
      overlapping: overlapping.value,
    }
  })

  /** 关闭右键菜单并清空上下文。 */
  function close(): void {
    at.value = null
    nodeId.value = null
    pasteAt.value = null
    overlapping.value = []
  }

  return {
    state,
    open: (point, target) => {
      at.value = { x: point.x, y: point.y }
      pasteAt.value = point.pasteAt ?? null
      overlapping.value = point.overlapping ?? []
      nodeId.value = target
    },
    close,
    run: (action) => {
      const target = { nodeId: nodeId.value, pasteAt: pasteAt.value }
      close()
      RUNNERS[action](deps, target)
    },
    pickOverlap: (targetId) => {
      close()
      deps.selectOverlap?.(targetId)
    },
  }
}
