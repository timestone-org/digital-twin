/** @fileoverview 识别指针事件命中的画布接点或节点卡片标识。 */

export const PORT_NODE_ATTR = 'data-port-node' // 接点所属节点标识属性名。
export const PORT_NAME_ATTR = 'data-port-name' // 接点名称属性名。
export const PORT_SIDE_ATTR = 'data-port-side' // 接点方向属性名。
export const NODE_ID_ATTR = 'data-node-id' // 节点卡片标识属性名。

/** 连线端点的节点与接点信息。 */
export interface WireEnd {
  node: string
  port: string
  side: 'in' | 'out'
}

/**
 * 从 DOM 元素向上查找命中的接点端点信息。
 * @param element 指针命中的目标元素。
 */
export function portHitOf(element: HTMLElement | null): WireEnd | null {
  const host = element?.closest(`[${PORT_NODE_ATTR}]`)
  if (!(host instanceof HTMLElement)) return null
  const node = host.getAttribute(PORT_NODE_ATTR)
  const port = host.getAttribute(PORT_NAME_ATTR)
  const side = host.getAttribute(PORT_SIDE_ATTR)
  if (node === null || port === null) return null
  return { node, port, side: side === 'in' ? 'in' : 'out' }
}

/**
 * 从 DOM 元素向上查找命中的节点卡片标识。
 * @param element 指针命中的目标元素。
 */
export function nodeIdOf(element: HTMLElement | null): string | null {
  const host = element?.closest(`[${NODE_ID_ATTR}]`)
  if (!(host instanceof HTMLElement)) return null
  return host.getAttribute(NODE_ID_ATTR)
}
