/** @fileoverview 提供画布对齐、分布、剪贴板、自动整理、微调与删线等共享动作。 */
import type { useToast } from '@dt/ui'

import { OBSERVER_LIMIT_MESSAGE } from './observerCatalog'
import { useAutoLayout } from './useAutoLayout'
import type { CanvasHandle } from './useAutoLayout'
import type { GraphClip } from './clipboard'
import { clipOf, readClip, writeClip } from './clipboard'
import type { AlignKind, NodeRect } from './nodeLayout'
import { alignTo, distributeAlong } from './nodeLayout'
import type { useCanvasSelection } from './useCanvasSelection'
import type { CanvasPoint } from './useCanvasViewport'
import type { useModelingGraph } from './useModelingGraph'

const DUPLICATE_OFFSET = 40 // 再制节点时的坐标偏移量

export type { CanvasHandle, LayoutSizes } from './useAutoLayout'

/** 画布编辑动作所需依赖。 */
export interface CanvasActionDeps {
  graph: ReturnType<typeof useModelingGraph>
  selection: ReturnType<typeof useCanvasSelection>
  /** 获取当前画布句柄，未挂载时返回 null。 */
  canvas: () => CanvasHandle | null
  toast: ReturnType<typeof useToast>
}

/**
 * 获取当前选中节点的矩形边界列表。
 * @param deps 画布动作依赖
 */
function selectedRects(deps: CanvasActionDeps): NodeRect[] {
  const wanted = new Set(deps.selection.selectedNodeIds.value)
  return (deps.canvas()?.rects() ?? []).filter((rect) => wanted.has(rect.id))
}

/**
 * 计算将剪贴板内容移动到指定中心点所需的平移量。
 * @param clip 剪贴板图片段
 * @param center 目标中心坐标
 */
function shiftToCenter(clip: GraphClip, center: CanvasPoint): CanvasPoint {
  const left = Math.min(...clip.nodes.map((node) => node.position.left))
  const top = Math.min(...clip.nodes.map((node) => node.position.top))
  return { left: center.left - left, top: center.top - top }
}

/**
 * 创建对齐、分布、自动整理与微调动作集合。
 * @param deps 画布动作依赖
 */
function arrangeActions(deps: CanvasActionDeps) {
  return {
    align: (kind: AlignKind): void => {
      const moves = alignTo(selectedRects(deps), kind)
      if (moves.size > 0) deps.graph.moveNodes(moves)
    },
    spread: (axis: 'x' | 'y'): void => {
      const moves = distributeAlong(selectedRects(deps), axis)
      if (moves.size > 0) deps.graph.moveNodes(moves)
    },
    autoLayout: useAutoLayout(deps.graph, deps.canvas, (message) =>
      deps.toast.error(message),
    ),
    nudge: (deltaLeft: number, deltaTop: number): void => {
      const moves = new Map<string, CanvasPoint>()
      for (const rect of selectedRects(deps)) {
        moves.set(rect.id, {
          left: rect.left + deltaLeft,
          top: rect.top + deltaTop,
        })
      }
      if (moves.size > 0) deps.graph.moveNodes(moves)
    },
  }
}

/**
 * 创建复制、粘贴与再制动作集合。
 * @param deps 画布动作依赖
 */
function clipboardActions(deps: CanvasActionDeps) {
  const { graph, selection, toast } = deps
  /** 从当前选中节点构建剪贴板片段。 */
  const selectedClip = () =>
    clipOf(
      graph.graph.value.nodes,
      graph.graph.value.edges,
      selection.selectedNodeIds.value,
      graph.graph.value.observations,
    )

  /**
   * 在指定偏移量处粘贴图片段并选中新节点。
   * @param clip 剪贴板图片段
   * @param offset 粘贴位置偏移量
   */
  function pasteAt(clip: GraphClip, offset: CanvasPoint): void {
    const pasted = graph.paste(
      clip.nodes,
      clip.edges,
      offset,
      clip.observations,
    )
    if (pasted.length) selection.selectNodes(pasted)
    else toast.warning(OBSERVER_LIMIT_MESSAGE)
  }
  return {
    copy: (): void => {
      const clip = selectedClip()
      if (clip === null) {
        toast.info('请先选择要复制的节点')
        return
      }
      writeClip(clip)
      toast.success(`已复制 ${clip.nodes.length} 个节点，支持跨工作流粘贴。`)
    },
    paste: (): void => {
      const clip = readClip()
      if (clip === null) {
        toast.info('剪贴板中暂无可粘贴的节点')
        return
      }
      const center = deps.canvas()?.center() ?? { left: 80, top: 80 }
      pasteAt(clip, shiftToCenter(clip, center))
    },
    duplicate: (): void => {
      const clip = selectedClip()
      if (clip) pasteAt(clip, { left: DUPLICATE_OFFSET, top: DUPLICATE_OFFSET })
    },
  }
}

/**
 * 创建删除、断线与全选动作集合。
 * @param deps 画布动作依赖
 */
function removalActions(deps: CanvasActionDeps) {
  const { graph, selection } = deps
  return {
    removeSelected: (): void => {
      graph.removeSelection(
        selection.selectedNodeIds.value,
        selection.selectedEdgeIds.value,
      )
      selection.clear()
    },
    removeEdge: (id: string): void => {
      graph.removeEdges([id])
      selection.clear()
    },
    disconnect: (nodeId: string): void => {
      const gone = graph.graph.value.edges
        .filter((edge) => edge.to_node === nodeId)
        .map((edge) => edge.id)
      if (gone.length > 0) graph.removeEdges(gone)
    },
    selectAll: (): void => {
      selection.selectNodes(graph.nodeIds.value)
    },
  }
}

/**
 * 组合画布的全部通用编辑与视图动作。
 * @param deps 画布动作依赖
 */
export function useCanvasActions(deps: CanvasActionDeps) {
  return {
    ...arrangeActions(deps),
    ...clipboardActions(deps),
    ...removalActions(deps),
    fit: (): void => deps.canvas()?.fit(),
    canPaste: (): boolean => readClip() !== null,
  }
}
