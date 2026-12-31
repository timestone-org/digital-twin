/** @fileoverview 根据节点卡片尺寸自动整理画布布局并适配视野。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'
import { nextTick, onBeforeUnmount } from 'vue'
import { describeError } from '@/composables/useAsyncList'
import { layoutGraph } from './autoLayout'
import type { useModelingGraph } from './useModelingGraph'
import type { NodeRect } from './nodeLayout'
import type { CanvasPoint, FitOptions } from './useCanvasViewport'

/** 节点标识到实测宽高的映射。 */
export type LayoutSizes = ReadonlyMap<string, { width: number; height: number }>

/** 画布视图暴露给动作层的几何与视口控制句柄。 */
export interface CanvasHandle {
  fit: (sizes?: LayoutSizes, options?: FitOptions) => void
  focusNode?: (id: string) => void
  rects: () => NodeRect[]
  sizes: () => LayoutSizes
  layoutOperators?: () => ReadonlyMap<string, ModelingOperator>
  layoutSizes?: () => Promise<LayoutSizes>
  isInteracting?: () => boolean
  center: () => CanvasPoint
}

/**
 * 计算自动布局后位置发生变化的节点移动映射。
 * @param graph 当前建模工作流图
 * @param sizes 各节点实测宽高映射
 * @param canvas 画布控制句柄
 */
function movedNodes(
  graph: ModelingGraph,
  sizes: LayoutSizes,
  canvas: CanvasHandle,
) {
  const moves = layoutGraph(graph, sizes, undefined, canvas.layoutOperators?.())
  for (const node of [...graph.nodes, ...(graph.observations ?? [])]) {
    const at = moves.get(node.id)
    if (at && at.left === node.position.left && at.top === node.position.top)
      moves.delete(node.id)
  }
  return moves
}

/**
 * 创建画布自动整理与视野适配动作。
 * @param editor 工作流图编辑器状态
 * @param currentCanvas 获取当前画布句柄的函数
 * @param reportError 错误提示回调
 */
export function useAutoLayout(
  editor: ReturnType<typeof useModelingGraph>,
  currentCanvas: () => CanvasHandle | null,
  reportError: (message: string) => void,
): () => void {
  let generation = 0
  let isActive = true
  onBeforeUnmount(() => {
    isActive = false
  })
  return () => {
    const request = ++generation
    const canvas = currentCanvas()
    const original = editor.graph.value
    if (!isActive || !canvas || !original.nodes.length) return
    /**
     * 判断当前布局请求是否仍对应活跃且未变更的画布状态。
     * @param graph 发起或应用布局时的工作流图引用
     */
    const isCurrent = (graph: ModelingGraph) =>
      isActive &&
      request === generation &&
      canvas === currentCanvas() &&
      graph === editor.graph.value &&
      !canvas.isInteracting?.()
    /**
     * 应用节点新位置并适配画布视野。
     * @param sizes 各节点实测宽高映射
     */
    const arrange = (sizes: LayoutSizes): void => {
      if (!isCurrent(original)) return
      const moves = movedNodes(original, sizes, canvas)
      if (moves.size) editor.moveNodes(moves)
      const arranged = editor.graph.value
      void nextTick(() => {
        if (isCurrent(arranged)) canvas.fit(sizes)
      })
    }
    if (!canvas.layoutSizes) return arrange(canvas.sizes())
    void canvas
      .layoutSizes()
      .then(arrange)
      .catch((error: unknown) => {
        if (isCurrent(original)) reportError(describeError(error))
      })
  }
}
