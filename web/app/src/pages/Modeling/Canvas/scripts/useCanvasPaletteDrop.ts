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

interface PaletteState {
  graph: ModelingGraph
  operators: ReadonlyMap<string, ModelingOperator>
  isReadonly: boolean
  isSnapping: boolean
}
type Source = [] | [node: string] | [node: string, port: string]
interface DropHandlers {
  operator: (code: string, at: CanvasPoint) => void
  observer: (
    kind: ModelingObservationKind,
    at: CanvasPoint,
    ...source: Source
  ) => void
}
type Size = typeof CARD_SIZE

/** 拖动期间浏览器仅开放 MIME 列表；内容只能在 drop 时读取。 */
function previewSize(types: readonly string[]): Size | null {
  if (types.includes(OBSERVATION_MIME)) return OBSERVATION_SIZE
  if (!types.includes(OPERATOR_MIME)) return null
  return types.includes(WIDE_OPERATOR_MIME) ? WIDE_CARD_SIZE : CARD_SIZE
}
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

/** 预览层以中心点定位，落件事件传左上角。 */
function ghostAt(corner: CanvasPoint, size: Size) {
  return {
    left: corner.left + size.width / 2,
    top: corner.top + size.height / 2,
    size,
  }
}

/** 指针、吸附、预览与最终落件共用画布坐标。 */
export function useCanvasPaletteDrop(
  state: PaletteState,
  toCanvas: (x: number, y: number) => CanvasPoint,
  add: DropHandlers,
) {
  const dropAt = shallowRef<(CanvasPoint & { size: Size }) | null>(null)
  function origin(event: DragEvent, size: Size): CanvasPoint {
    const cursor = toCanvas(event.clientX, event.clientY)
    const corner = {
      left: cursor.left - size.width / 2,
      top: cursor.top - size.height / 2,
    }
    return state.isSnapping ? snapToGrid(corner) : corner
  }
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
