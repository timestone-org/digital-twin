/**
 * @fileoverview 节点位姿与坐标变换工具，提供盒中心换算、CSS 变换串、端口世界坐标与朝向计算及正向保持变换。
 */
import { perimeterPoint, resolveSide, sideNormal } from './geometry'
import { TWIN_2D_SIDE_PRIORITY } from './kinds'
import { twin2dOutlinePoint } from './outline'
import type { Box, PerimeterPoint, Pt } from './geometry'
import type { Twin2dNodeRotation, Twin2dSide } from './kinds'
import type {
  Twin2dNode,
  Twin2dNodeSize,
  Twin2dNodeStyle,
  Twin2dOutline,
  Twin2dPort,
  Twin2dPortAt,
} from './types'

// 四档离散旋转角的余弦精确值
const TURN_COS: Readonly<Record<Twin2dNodeRotation, number>> = Object.freeze({
  0: 1,
  90: 0,
  180: -1,
  270: 0,
})

// 四档离散旋转角的正弦精确值
const TURN_SIN: Readonly<Record<Twin2dNodeRotation, number>> = Object.freeze({
  0: 0,
  90: 1,
  180: 0,
  270: -1,
})

/** 一个节点的位姿：旋转的 cos/sin 与两轴镜像因子。 */
interface NodePose {
  deg: Twin2dNodeRotation
  cos: number
  sin: number
  sx: number
  sy: number
}

/**
 * 提取节点的旋转与镜像位姿参数。
 * @param node 节点实例
 */
function poseOf(node: Twin2dNode): NodePose {
  return {
    deg: node.rotate,
    cos: TURN_COS[node.rotate],
    sin: TURN_SIN[node.rotate],
    sx: node.flipX ? -1 : 1,
    sy: node.flipY ? -1 : 1,
  }
}

/**
 * 对相对中心的位移向量应用镜像与旋转变换。
 * @param x 相对横坐标
 * @param y 相对纵坐标
 * @param pose 节点位姿参数
 */
function rotateFlip(x: number, y: number, pose: NodePose): Pt {
  const mx = x * pose.sx
  const my = y * pose.sy
  return {
    x: mx * pose.cos - my * pose.sin,
    y: mx * pose.sin + my * pose.cos,
  }
}

/**
 * 对相对中心的位移向量执行旋转与镜像的逆变换。
 * @param x 相对横坐标
 * @param y 相对纵坐标
 * @param pose 节点位姿参数
 */
function unrotateUnflip(x: number, y: number, pose: NodePose): Pt {
  const rx = x * pose.cos + y * pose.sin
  const ry = -x * pose.sin + y * pose.cos
  return { x: rx * pose.sx, y: ry * pose.sy }
}

/**
 * 将盒内未变换点转换为画布坐标点。
 * @param p 盒内原始点
 * @param box 节点中心参考盒
 * @param pose 节点位姿参数
 */
function worldPoint(p: Pt, box: Box, pose: NodePose): Pt {
  const moved = rotateFlip(p.x - box.x, p.y - box.y, pose)
  return { x: box.x + moved.x, y: box.y + moved.y }
}

/**
 * 将节点左上角坐标与尺寸转换为以中心为参考的盒。
 * @param node 节点实例
 * @param size 样式默认尺寸
 */
export function centerBoxOf(node: Twin2dNode, size: Twin2dNodeSize): Box {
  const w = node.w > 0 ? node.w : size.w
  const h = node.h > 0 ? node.h : size.h
  return { x: node.x + w / 2, y: node.y + h / 2, w, h }
}

/**
 * 生成节点根元素的 CSS transform 变换字符串。
 * @param node 节点实例
 */
export function nodeTransformCss(node: Twin2dNode): string {
  const pose = poseOf(node)
  const move = `translate(${node.x}px, ${node.y}px)`
  const turn = `rotate(${pose.deg}deg)`
  const mirror = `scale(${pose.sx}, ${pose.sy})`
  return `${move} ${turn} ${mirror}`
}

/**
 * 将未变换点按节点位姿映射为画布坐标点。
 * @param p 未变换点
 * @param node 节点实例
 * @param size 样式默认尺寸
 */
export function applyNodeTransform(
  p: Pt,
  node: Twin2dNode,
  size: Twin2dNodeSize,
): Pt {
  return worldPoint(p, centerBoxOf(node, size), poseOf(node))
}

/**
 * 将变换后的画布坐标点还原到节点未变换坐标系。
 * @param p 变换后点
 * @param node 节点实例
 * @param size 样式默认尺寸
 */
export function invertNodeTransform(
  p: Pt,
  node: Twin2dNode,
  size: Twin2dNodeSize,
): Pt {
  const box = centerBoxOf(node, size)
  const back = unrotateUnflip(p.x - box.x, p.y - box.y, poseOf(node))
  return { x: box.x + back.x, y: box.y + back.y }
}

/**
 * 查找节点上的端口定义，优先使用节点级覆盖。
 * @param node 节点实例
 * @param style 节点样式
 * @param portId 端口 id
 */
function resolvePort(
  node: Twin2dNode,
  style: Twin2dNodeStyle,
  portId: string,
): Twin2dPort | null {
  const own = node.ports.find((port) => port.id === portId)
  if (own !== undefined) return own
  return style.ports.find((port) => port.id === portId) ?? null
}

/**
 * 计算端口在未变换节点盒内的局部落点。
 * @param box 节点中心参考盒
 * @param at 端口落点配置
 * @param outline 样式外缘轮廓
 */
function portLocalPoint(
  box: Box,
  at: Twin2dPortAt,
  outline: Twin2dOutline,
): Pt {
  const raw: PerimeterPoint =
    at.kind === 'xy'
      ? {
          point: {
            x: box.x - box.w / 2 + box.w * at.x,
            y: box.y - box.h / 2 + box.h * at.y,
          },
          normal: { x: 0, y: 0 },
        }
      : perimeterPoint(box, at.t)
  return twin2dOutlinePoint(box, outline, raw).point
}

/**
 * 将方向向量归类为四向边朝向。
 * @param dir 单位方向向量
 */
function sideOfDir(dir: Pt): Twin2dSide {
  if (Math.abs(dir.x) > Math.abs(dir.y)) return dir.x > 0 ? 'right' : 'left'
  return dir.y > 0 ? 'bottom' : 'top'
}

/**
 * 计算指定端口在画布坐标系中的世界位置。
 * @param node 节点实例
 * @param style 节点样式
 * @param portId 端口 id
 */
export function portWorldPos(
  node: Twin2dNode,
  style: Twin2dNodeStyle,
  portId: string,
): Pt | null {
  const port = resolvePort(node, style, portId)
  if (port === null) return null
  const box = centerBoxOf(node, style.size)
  return worldPoint(
    portLocalPoint(box, port.at, style.outline),
    box,
    poseOf(node),
  )
}

/**
 * 计算指定端口经过节点位姿变换后的出线朝向。
 * @param node 节点实例
 * @param style 节点样式
 * @param portId 端口 id
 */
export function portWorldSide(
  node: Twin2dNode,
  style: Twin2dNodeStyle,
  portId: string,
): Twin2dSide {
  const port = resolvePort(node, style, portId)
  if (port === null) return TWIN_2D_SIDE_PRIORITY[0]
  const box = centerBoxOf(node, style.size)
  const dir = sideNormal(resolveSide(box, port.side, port.at))
  return sideOfDir(rotateFlip(dir.x, dir.y, poseOf(node)))
}

/**
 * 生成用于抵消节点旋转与镜像的保持正立 CSS 变换串。
 * @param node 节点实例
 */
export function keepUprightCss(node: Twin2dNode): string {
  const pose = poseOf(node)
  if (pose.deg === 0 && pose.sx === 1 && pose.sy === 1) return 'none'
  return `scale(${pose.sx}, ${pose.sy}) rotate(${-pose.deg}deg)`
}
