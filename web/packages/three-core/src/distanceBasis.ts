/** @fileoverview 提供信息牌与能量流等覆盖层元素在距离计算时使用的基准点解析。 */
import type { TwinAnchor, TwinFlowLink, TwinPanel, Vec3 } from '@dt/twin-config'
import * as THREE from 'three'

const MIN_SEGMENT = 1e-6 // 相邻重合点判定距离阈值
const MIDPOINT_T = 0.5 // 曲线中点归一化参数

/**
 * 计算信息牌在三维空间中的基准落点。
 * @param panel 信息牌配置
 * @param anchors 锚点配置列表
 */
export function panelPositionOf(
  panel: TwinPanel,
  anchors: readonly TwinAnchor[],
): Vec3 {
  const anchor =
    panel.anchorId === ''
      ? undefined
      : anchors.find((item) => item.id === panel.anchorId)
  const base = anchor?.position ?? panel.position
  return [
    base[0] + panel.offset[0],
    base[1] + panel.offset[1],
    base[2] + panel.offset[2],
  ]
}

/**
 * 解析能量流路径对应的有效途经点列表。
 * @param flow 能量流配置
 * @param anchorById 锚点映射表
 */
export function flowPathPointsOf(
  flow: TwinFlowLink,
  anchorById: ReadonlyMap<string, TwinAnchor>,
): THREE.Vector3[] {
  const points: THREE.Vector3[] = []
  for (const anchorId of flow.pathAnchors) {
    const anchor = anchorById.get(anchorId)
    if (anchor === undefined) continue
    const point = new THREE.Vector3(...anchor.position)
    const last = points[points.length - 1]
    if (last !== undefined && last.distanceTo(point) <= MIN_SEGMENT) continue
    points.push(point)
  }
  return points
}

/**
 * 获取路径曲线的中点坐标。
 * @param curve 路径曲线
 */
export function curveMidpoint(curve: THREE.CatmullRomCurve3): THREE.Vector3 {
  return curve.getPointAt(MIDPOINT_T)
}

/**
 * 计算能量流用于距离判定的中点坐标。
 * @param flow 能量流配置
 * @param anchors 锚点配置列表
 */
export function flowMidpointOf(
  flow: TwinFlowLink,
  anchors: readonly TwinAnchor[],
): THREE.Vector3 | null {
  const byId = new Map(anchors.map((anchor) => [anchor.id, anchor]))
  const points = flowPathPointsOf(flow, byId)
  if (points.length < 2) return null
  return curveMidpoint(new THREE.CatmullRomCurve3(points))
}
