/** @fileoverview 在同一画布坐标系内实测卡片与具名接点，供数据边、观察线和拖拽共用。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'
import { onBeforeUnmount, shallowReactive } from 'vue'
import { CARD_SIZE, OBSERVATION_SIZE, cardSizeOf } from './nodeCardSize'
import type { NodeRect } from './nodeLayout'
import type { CanvasPoint, CanvasRect } from './useCanvasViewport'
import { PORT_NAME_ATTR, PORT_SIDE_ATTR } from './portHits'
import type { WireEnd } from './portHits'

/** 节点或观察卡片的像素尺寸。 */
type Size = { width: number; height: number }
/** 端口标识到相对卡片左上角偏移量的映射。 */
type PortOffsets = Map<string, CanvasPoint>
/** 节点标识到实测尺寸的只读映射。 */
type Sizes = ReadonlyMap<string, Size>

/**
 * 获取指定节点或观察卡片在画布坐标系中的矩形范围。
 * @param sizes 已实测的卡片尺寸映射
 * @param graph 当前建模工作流图
 * @param id 目标节点或观察卡片标识
 */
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

/**
 * 获取指定或全部画布卡片的矩形范围列表。
 * @param sizes 已实测的卡片尺寸映射
 * @param graph 当前建模工作流图
 * @param ids 需筛选的卡片标识列表
 */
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

/**
 * 在缺少实测接点时计算连线端点的默认相对位置。
 * @param graph 当前建模工作流图
 * @param operators 算子定义映射
 * @param at 目标连线端点
 * @param size 卡片参考尺寸
 */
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

/**
 * 按算子端口定义估算端点相对于卡片左上角的位置。
 * @param spec 算子定义
 * @param at 目标连线端点
 * @param size 卡片参考尺寸
 */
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

/**
 * 计算容器内各端口锚点相对于卡片左上角的坐标映射。
 * @param host 卡片根元素
 * @param bounds 卡片在视口中的包围盒
 * @param size 卡片在画布坐标系中的尺寸
 */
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

/**
 * 判断两组端口偏移量是否存在可见变化。
 * @param before 变更前的端口偏移映射
 * @param next 最新测得的端口偏移映射
 */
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

/**
 * 创建更新卡片尺寸与端口偏移状态的测量函数。
 * @param sizes 卡片尺寸映射
 * @param offsets 端口偏移映射
 */
function measurement(
  sizes: Map<string, Size>,
  offsets: Map<string, PortOffsets>,
) {
  return (id: string, host: Element, box?: Size): void => {
    if (!(host instanceof HTMLElement)) return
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
/**
 * 创建计算连线端点画布绝对坐标的查询函数。
 * @param sizes 卡片尺寸映射
 * @param offsets 端口偏移映射
 */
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
/** 管理画布卡片尺寸、端口接点测量与绑定清理。 */
export function useNodeAnchors() {
  const sizes = shallowReactive(new Map<string, Size>())
  const offsets = shallowReactive(new Map<string, PortOffsets>())
  const bindings = new Map<
    string,
    { host: Element; resize: ResizeObserver; content: MutationObserver }
  >()

  /**
   * 解除指定卡片的尺寸与内容观察并清除其测量记录。
   * @param id 卡片标识
   */
  function unbind(id: string): void {
    const previous = bindings.get(id)
    previous?.resize.disconnect()
    previous?.content.disconnect()
    bindings.delete(id)
    offsets.delete(id)
    sizes.delete(id)
  }

  const measure = measurement(sizes, offsets)
  /**
   * 为指定卡片绑定或解绑测量观察器。
   * @param id 卡片标识
   * @param host 卡片根元素，为空时仅解除绑定
   */
  function bind(id: string, host: Element | null): void {
    if (bindings.get(id)?.host === host) return
    unbind(id)
    if (!host) return
    const resize = new ResizeObserver((entries) =>
      measure(id, host, entries[0]?.contentRect),
    )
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
