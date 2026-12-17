/** @fileoverview 按完整卡面整理画布；测量作废、编辑切换与拖动不进入撤销栈。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'
import { nextTick, onBeforeUnmount } from 'vue'
import { describeError } from '@/composables/useAsyncList'
import { layoutGraph } from './autoLayout'
import type { useModelingGraph } from './useModelingGraph'
import type { NodeRect } from './nodeLayout'
import type { CanvasPoint, FitOptions } from './useCanvasViewport'

/** 画布组件暴露出来的那几件事，动作要靠它拿实测几何。 */
export type LayoutSizes = ReadonlyMap<string, { width: number; height: number }>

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
    const isCurrent = (graph: ModelingGraph) =>
      isActive &&
      request === generation &&
      canvas === currentCanvas() &&
      graph === editor.graph.value &&
      !canvas.isInteracting?.()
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
