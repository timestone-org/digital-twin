/** @fileoverview 在同一画布坐标系内实测卡片与具名接点，供数据边、观察线和拖拽共用。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'
import { onBeforeUnmount, shallowReactive } from 'vue'
import { CARD_SIZE, OBSERVATION_SIZE, cardSizeOf } from './nodeCardSize'
import type { NodeRect } from './nodeLayout'
import type { CanvasPoint, CanvasRect } from './useCanvasViewport'
import { PORT_NAME_ATTR, PORT_SIDE_ATTR } from './portHits'
import type { WireEnd } from './portHits'

type Size = { width: number; height: number }
type PortOffsets = Map<string, CanvasPoint>
type Sizes = ReadonlyMap<string, Size>

function rectIn(
  sizes: Sizes,
  graph: ModelingGraph,
  id: string,
): CanvasRect | null {
  const node = graph.nodes.find((item) => item.id === id)
  if (node) return { ...node.position, ...(sizes.get(id) ?? CARD_SIZE) }
  const chart = graph.observations?.find((item) => item.id === id)
  return chart
    ? { ...chart.position, ...(sizes.get(id) ?? OBSERVATION_SIZE) }
    : null
}

function rectsIn(
  sizes: Sizes,
  graph: ModelingGraph,
  ids?: readonly string[],
): NodeRect[] {
  const wanted = ids ? new Set(ids) : null
  return [...graph.nodes, ...(graph.observations ?? [])]
    .filter((item) => !wanted || wanted.has(item.id))
    .map((item) => ({
      id: item.id,
      ...item.position,
      ...(sizes.get(item.id) ??
        ('operator' in item ? CARD_SIZE : OBSERVATION_SIZE)),
    }))
}

function fallback(
  graph: ModelingGraph,
  operators: ReadonlyMap<string, ModelingOperator>,
  at: WireEnd,
  size?: Size,
): CanvasPoint | null {
  const node = graph.nodes.find((item) => item.id === at.node)
  if (!node)
    return at.side === 'in' && at.port === 'observe'
      ? { left: 0, top: (size ?? OBSERVATION_SIZE).height / 2 }
      : null
  return operatorOffset(operators.get(node.operator), at, size)
}

function operatorOffset(
  spec: ModelingOperator | undefined,
  at: WireEnd,
  size?: Size,
): CanvasPoint | null {
  if (!spec) return null
  const ports = at.side === 'out' ? spec.outputs : spec.inputs
  const index = ports.findIndex((item) => item.name === at.port)
  if (index < 0) return null
  const box = size ?? cardSizeOf(spec)
  return {
    left: at.side === 'out' ? box.width : 0,
    top: (box.height * (index + 1)) / (ports.length + 1),
  }
}

/** 端口中心相对于卡片左上角的世界坐标。 */
function measurePorts(host: Element, bounds: DOMRect, size: Size): PortOffsets {
  const found: PortOffsets = new Map()
  if (!bounds.width || !bounds.height) return found
  for (const port of host.querySelectorAll(
    `[${PORT_NAME_ATTR}][${PORT_SIDE_ATTR}]`,
  )) {
    const dot = (
      port.querySelector('[data-port-anchor]') ?? port
    ).getBoundingClientRect()
    found.set(
      `${port.getAttribute(PORT_SIDE_ATTR)}:${port.getAttribute(PORT_NAME_ATTR)}`,
      {
        left:
          ((dot.left + dot.width / 2 - bounds.left) * size.width) /
          bounds.width,
        top:
          ((dot.top + dot.height / 2 - bounds.top) * size.height) /
          bounds.height,
      },
    )
  }
  return found
}

function changed(before: PortOffsets | undefined, next: PortOffsets): boolean {
  if (!before || before.size !== next.size) return true
  for (const [key, point] of next) {
    const old = before.get(key)
    if (
      !old ||
      Math.abs(old.left - point.left) > 0.05 ||
      Math.abs(old.top - point.top) > 0.05
    )
      return true
  }
  return false
}

function measurement(
  sizes: Map<string, Size>,
  offsets: Map<string, PortOffsets>,
) {
  return (id: string, host: Element, box?: Size): void => {
    if (!(host instanceof HTMLElement)) return
    // DOMRectReadOnly 的宽高是原型访问器，进入布局缓存前须按字段取值。
    const { width, height } = box ?? {
      width: host.offsetWidth,
      height: host.offsetHeight,
    }
    const size = { width, height }
    if (!size.width || !size.height) return
    const old = sizes.get(id)
    if (old?.width !== size.width || old.height !== size.height)
      sizes.set(id, size)
    const next = measurePorts(host, host.getBoundingClientRect(), size)
    if (changed(offsets.get(id), next)) offsets.set(id, next)
  }
}
function anchorsFor(sizes: Sizes, offsets: ReadonlyMap<string, PortOffsets>) {
  return (
    graph: ModelingGraph,
    operators: ReadonlyMap<string, ModelingOperator>,
    at: WireEnd,
  ): CanvasPoint | null => {
    const rect = rectIn(sizes, graph, at.node)
    if (!rect) return null
    const offset =
      offsets.get(at.node)?.get(`${at.side}:${at.port}`) ??
      fallback(graph, operators, at, sizes.get(at.node))
    return offset
      ? { left: rect.left + offset.left, top: rect.top + offset.top }
      : null
  }
}
/** DOM 尺寸、端口实测和卸载清理。 */
export function useNodeAnchors() {
  const sizes = shallowReactive(new Map<string, Size>())
  const offsets = shallowReactive(new Map<string, PortOffsets>())
  const bindings = new Map<
    string,
    { host: Element; resize: ResizeObserver; content: MutationObserver }
  >()

  function unbind(id: string): void {
    const previous = bindings.get(id)
    previous?.resize.disconnect()
    previous?.content.disconnect()
    bindings.delete(id)
    offsets.delete(id)
    sizes.delete(id)
  }

  const measure = measurement(sizes, offsets)
  function bind(id: string, host: Element | null): void {
    if (bindings.get(id)?.host === host) return
    unbind(id)
    if (!host) return
    const resize = new ResizeObserver((entries) =>
      measure(id, host, entries[0]?.contentRect),
    )
    // 端口标签可因配置改变而换行，同时卡片总高也可能保持原值。
    const content = new MutationObserver(() => measure(id, host))
    content.observe(host, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', PORT_NAME_ATTR, PORT_SIDE_ATTR],
    })
    resize.observe(host)
    bindings.set(id, { host, resize, content })
    measure(id, host)
  }

  onBeforeUnmount(() => {
    for (const id of bindings.keys()) unbind(id)
  })
  return {
    sizes,
    bind,
    anchorOf: anchorsFor(sizes, offsets),
    rectOf: (graph: ModelingGraph, id: string) => rectIn(sizes, graph, id),
    rectsOf: (graph: ModelingGraph, ids?: readonly string[]) =>
      rectsIn(sizes, graph, ids),
  }
}
