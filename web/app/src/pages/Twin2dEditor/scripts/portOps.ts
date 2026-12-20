/**
 * @fileoverview 节点端口与姿态编排工具，提供端口世界坐标点计算、旋转档位吸附及批量拖拽吸附落位。
 */
import {
  TWIN_2D_NODE_ROTATIONS,
  finiteOr,
  oneOf,
  portWorldPos,
  portWorldSide,
  uniqueBy,
} from '@dt/twin2d'
import type {
  Pt,
  Twin2dNode,
  Twin2dNodeRotation,
  Twin2dNodeStyle,
  Twin2dSide,
} from '@dt/twin2d'

import { nodeSnapBox } from './entityBoxes'
import { snapNodeBox } from './snapping'
import type {
  Twin2dGuideLine,
  Twin2dSnapBox,
  Twin2dSnapOptions,
} from './snapping'

const KEY_SEP = '\u0000' // 端口组合键分隔符
const FULL_TURN = 360 // 整圆角度数
const TURN_STEP = 90 // 旋转吸附步进角度数
const DEG_PER_RAD = 180 / Math.PI // 弧度转角度系数
const NO_GUIDES: readonly Twin2dGuideLine[] = Object.freeze([]) // 空参考线列表常量

/** 画布上展示的单个端口点。 */
export interface Twin2dPortDot {
  /** 跨节点唯一的端口键。 */
  key: string
  /** 所属节点 id。 */
  nodeId: string
  /** 端口 id。 */
  portId: string
  /** 端口显示名称。 */
  name: string
  /** 端口世界坐标。 */
  at: Pt
  /** 端口出线方向。 */
  side: Twin2dSide
}

/** 一次批量拖动操作的上下文。 */
export interface Twin2dNodeDrag {
  /** 随拖动同步移动的节点 id 列表。 */
  ids: readonly string[]
  /** 作为吸附基准的主节点 id。 */
  leadId: string
  /** 横向原始位移。 */
  dx: number
  /** 纵向原始位移。 */
  dy: number
}

/** 一次拖动吸附后的节点结果与参考线。 */
export interface Twin2dNodeMove {
  /** 更新后的节点列表。 */
  nodes: readonly Twin2dNode[]
  /** 本帧命中的对齐参考线。 */
  guides: readonly Twin2dGuideLine[]
}

/**
 * 计算节点当前生效的全部端口世界坐标点与朝向。
 * @param node 节点实例
 * @param style 节点样式
 */
export function nodePortDots(
  node: Twin2dNode,
  style: Twin2dNodeStyle,
): readonly Twin2dPortDot[] {
  const dots: Twin2dPortDot[] = []
  for (const port of uniqueBy(
    [...node.ports, ...style.ports],
    (entry) => entry.id,
  )) {
    const at = portWorldPos(node, style, port.id)
    if (at === null) continue
    dots.push({
      key: `${node.id}${KEY_SEP}${port.id}`,
      nodeId: node.id,
      portId: port.id,
      name: port.name,
      at,
      side: portWorldSide(node, style, port.id),
    })
  }
  return dots
}

/**
 * 将连续角度吸附到最近的支持旋转档位。
 * @param deg 原始角度（度）
 */
export function snapRotation(deg: number): Twin2dNodeRotation {
  const wrapped = ((finiteOr(deg, 0) % FULL_TURN) + FULL_TURN) % FULL_TURN
  const turn = (Math.round(wrapped / TURN_STEP) * TURN_STEP) % FULL_TURN
  return oneOf(turn, TWIN_2D_NODE_ROTATIONS, 0)
}

/**
 * 根据指针绕节点中心扫过的角度计算目标旋转档位。
 * @param base 起始旋转档位
 * @param center 节点中心坐标
 * @param from 拖拽起点坐标
 * @param to 当前指针坐标
 */
export function rotationOf(
  base: Twin2dNodeRotation,
  center: Pt,
  from: Pt,
  to: Pt,
): Twin2dNodeRotation {
  const swept =
    Math.atan2(to.y - center.y, to.x - center.x) -
    Math.atan2(from.y - center.y, from.x - center.x)
  return snapRotation(base + swept * DEG_PER_RAD)
}

/**
 * 更新指定节点的旋转档位，未变化或节点不存在时返回原数组。
 * @param nodes 节点列表
 * @param id 目标节点 id
 * @param rotate 目标旋转档位
 */
export function withNodeRotation(
  nodes: readonly Twin2dNode[],
  id: string,
  rotate: Twin2dNodeRotation,
): readonly Twin2dNode[] {
  const target = nodes.find((node) => node.id === id)
  if (target === undefined || target.rotate === rotate) return nodes
  return nodes.map((node) => (node.id === id ? { ...node, rotate } : node))
}

/**
 * 收集非拖动节点的包围盒列表作为吸附参照。
 * @param nodes 节点列表
 * @param styles 节点样式映射表
 * @param moving 正在拖动的节点 id 集合
 */
function peerBoxes(
  nodes: readonly Twin2dNode[],
  styles: ReadonlyMap<string, Twin2dNodeStyle>,
  moving: ReadonlySet<string>,
): Twin2dSnapBox[] {
  const boxes: Twin2dSnapBox[] = []
  for (const node of nodes) {
    const style = styles.get(node.styleId)
    if (moving.has(node.id) || style === undefined) continue
    boxes.push(nodeSnapBox(node, style))
  }
  return boxes
}

/**
 * 计算批量拖动在吸附后的目标节点位置与对齐参考线。
 * @param nodes 节点列表
 * @param styles 节点样式映射表
 * @param drag 拖动参数
 * @param snap 吸附配置
 */
export function snapDragNodes(
  nodes: readonly Twin2dNode[],
  styles: ReadonlyMap<string, Twin2dNodeStyle>,
  drag: Twin2dNodeDrag,
  snap: Twin2dSnapOptions,
): Twin2dNodeMove {
  const moving = new Set(drag.ids)
  const lead = nodes.find((node) => node.id === drag.leadId)
  const style = lead === undefined ? undefined : styles.get(lead.styleId)
  if (lead === undefined || style === undefined) {
    return { nodes, guides: NO_GUIDES }
  }
  const box = nodeSnapBox(lead, style)
  const hit = snapNodeBox(
    {
      ...box,
      x: box.x + finiteOr(drag.dx, 0),
      y: box.y + finiteOr(drag.dy, 0),
    },
    peerBoxes(nodes, styles, moving),
    snap,
  )
  const dx = hit.x - box.x
  const dy = hit.y - box.y
  if (dx === 0 && dy === 0) return { nodes, guides: hit.guides }
  return {
    nodes: nodes.map((node) =>
      moving.has(node.id) ? { ...node, x: node.x + dx, y: node.y + dy } : node,
    ),
    guides: hit.guides,
  }
}
