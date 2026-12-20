/** @fileoverview 将面板拖入手势映射为画布落点、预览和可选的观察来源。 */
import type {
  ModelingGraph,
  ModelingObservationKind,
  ModelingOperator,
} from '@dt/contracts'
import { shallowRef } from 'vue'

import { OBSERVATION_MIME, OPERATOR_MIME, WIDE_OPERATOR_MIME } from './dragMime'
import {
  CARD_SIZE,
  OBSERVATION_SIZE,
  WIDE_CARD_SIZE,
  cardSizeOf,
} from './nodeCardSize'
import { snapToGrid } from './nodeLayout'
import { isObserverKind } from './observerCatalog'
import { NODE_ID_ATTR, PORT_NODE_ATTR, nodeIdOf, portHitOf } from './portHits'
import type { CanvasPoint } from './useCanvasViewport'

/** 面板拖放所需画布状态。 */
interface PaletteState {
  graph: ModelingGraph
  operators: ReadonlyMap<string, ModelingOperator>
  isReadonly: boolean
  isSnapping: boolean
}

/** 观察节点拖放时附带的可选来源节点与端口元组。 */
type Source = [] | [node: string] | [node: string, port: string]

/** 算子与观察节点拖放完成回调。 */
interface DropHandlers {
  operator: (code: string, at: CanvasPoint) => void
  observer: (
    kind: ModelingObservationKind,
    at: CanvasPoint,
    ...source: Source
  ) => void
}

/** 卡片预览尺寸类型。 */
type Size = typeof CARD_SIZE

/**
 * 根据拖拽载荷类型推断落点预览尺寸。
 * @param types 拖拽数据类型列表
 */
function previewSize(types: readonly string[]): Size | null {
  if (types.includes(OBSERVATION_MIME)) return OBSERVATION_SIZE
  if (!types.includes(OPERATOR_MIME)) return null
  return types.includes(WIDE_OPERATOR_MIME) ? WIDE_CARD_SIZE : CARD_SIZE
}

/**
 * 解析拖放目标元素对应的可选来源节点与输出端口。
 * @param target 拖放事件目标元素
 * @param graph 当前建模工作流图
 */
function sourceOf(target: EventTarget | null, graph: ModelingGraph): Source {
  const hit =
    target instanceof Element
      ? target.closest<HTMLElement>(`[${PORT_NODE_ATTR}], [${NODE_ID_ATTR}]`)
      : null
  const node = nodeIdOf(hit)
  if (!node || !graph.nodes.some((n) => n.id === node)) return []
  const port = portHitOf(hit)
  return port?.side === 'out' && port.node === node ? [node, port.port] : [node]
}

/**
 * 由卡片左上角坐标计算预览层中心定位与尺寸。
 * @param corner 卡片左上角画布坐标
 * @param size 卡片尺寸
 */
function ghostAt(corner: CanvasPoint, size: Size) {
  return {
    left: corner.left + size.width / 2,
    top: corner.top + size.height / 2,
    size,
  }
}

/**
 * 处理面板算子与观察节点拖入画布的预览和落点解析。
 * @param state 画布拖放状态
 * @param toCanvas 屏幕坐标转画布坐标函数
 * @param add 算子与观察节点创建回调
 */
export function useCanvasPaletteDrop(
  state: PaletteState,
  toCanvas: (x: number, y: number) => CanvasPoint,
  add: DropHandlers,
) {
  const dropAt = shallowRef<(CanvasPoint & { size: Size }) | null>(null)
  /**
   * 计算拖放元素在画布上的左上角落点坐标。
   * @param event 拖拽事件
   * @param size 元素卡片尺寸
   */
  function origin(event: DragEvent, size: Size): CanvasPoint {
    const cursor = toCanvas(event.clientX, event.clientY)
    const corner = {
      left: cursor.left - size.width / 2,
      top: cursor.top - size.height / 2,
    }
    return state.isSnapping ? snapToGrid(corner) : corner
  }
  /**
   * 更新拖拽悬停期间的落点预览状态。
   * @param event 拖拽悬停事件
   */
  function onDragOver(event: DragEvent): void {
    event.preventDefault()
    const transfer = event.dataTransfer
    if (!transfer) return
    const size = state.isReadonly ? null : previewSize(transfer.types)
    transfer.dropEffect = size ? 'copy' : 'none'
    if (!size) {
      dropAt.value = null
      return
    }
    dropAt.value = ghostAt(origin(event, size), size)
  }
  /**
   * 处理拖放释放并触发对应算子或观察节点的创建回调。
   * @param event 拖放释放事件
   */
  function onDrop(event: DragEvent): void {
    event.preventDefault()
    dropAt.value = null
    const transfer = event.dataTransfer
    if (!transfer || state.isReadonly) return
    if (transfer.types?.includes(OBSERVATION_MIME)) {
      const kind = transfer.getData(OBSERVATION_MIME)
      if (isObserverKind(kind))
        add.observer(
          kind,
          origin(event, OBSERVATION_SIZE),
          ...sourceOf(event.target, state.graph),
        )
      return
    }
    if (!transfer.types?.includes(OPERATOR_MIME)) return
    const code = transfer.getData(OPERATOR_MIME)
    if (code)
      add.operator(code, origin(event, cardSizeOf(state.operators.get(code))))
  }
  return { dropAt, onDragOver, onDrop }
}
