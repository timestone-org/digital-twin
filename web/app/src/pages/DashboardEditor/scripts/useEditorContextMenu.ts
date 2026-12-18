/**
 * @fileoverview 画布右键菜单的状态与分发：持有落点与目标节点，按当前状态算条目，
 * 再把每一项翻成既有动作。动作表与现状取值在 `contextMenuRunners.ts`。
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

/** 右键落点处重叠的一个图层选项，按智能点选优先级从上到下排列。 */
export interface OverlappingLayerOption {
  nodeId: string
  label: string
  isSelected: boolean
  isLocked: boolean
}

/** 打开菜单的落点：x/y 是视口坐标（定位菜单）；pasteAt 是空白处右键的画布落点。 */
export interface ContextMenuOpenAt {
  x: number
  y: number
  pasteAt?: PastePoint | null
  overlapping?: readonly OverlappingLayerOption[]
}

/** 打开中的菜单：落点、目标节点、算好的条目与同坐标重叠图层；没开着为 null。 */
export interface ContextMenuState {
  at: { x: number; y: number }
  nodeId: string | null
  groups: readonly ContextMenuGroup[]
  overlapping?: readonly OverlappingLayerOption[]
}

export interface EditorContextMenu {
  state: ComputedRef<ContextMenuState | null>
  open: (at: ContextMenuOpenAt, nodeId: string | null) => void
  close: () => void
  /** 执行一项并收起菜单。 */
  run: (action: ContextMenuAction) => void
  /** 从右键重叠图层列表精准选中某个节点（若已锁定则一并解锁）。 */
  pickOverlap: (nodeId: string) => void
}

/**
 * 装上右键菜单。
 * @param deps 编辑器、动作与画布提供的两个出口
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
      // 先收菜单再动手：删除会弹确认框，菜单浮在它上面会抢焦点
      close()
      RUNNERS[action](deps, target)
    },
    pickOverlap: (targetId) => {
      close()
      deps.selectOverlap?.(targetId)
    },
  }
}
