/** @fileoverview 信息牌屏幕投影工具，提供视锥裁剪与多边形外扩计算。 */
import * as THREE from 'three'

// 齐次裁剪空间的六个视锥平面
const PLANES: readonly (readonly [number, number, number, number])[] = [
  [1, 0, 0, 1],
  [-1, 0, 0, 1],
  [0, 1, 0, 1],
  [0, -1, 0, 1],
  [0, 0, 1, 1],
  [0, 0, -1, 1],
]

/**
 * 将多边形按指定齐次平面裁剪。
 * @param points 多边形顶点列表
 * @param plane 裁剪平面系数
 */
function clip(
  points: THREE.Vector4[],
  plane: readonly [number, number, number, number],
): THREE.Vector4[] {
  /**
   * 计算顶点到裁剪平面的有符号距离。
   * @param point 待测齐次顶点
   */
  const distance = (point: THREE.Vector4) =>
    point.x * plane[0] +
    point.y * plane[1] +
    point.z * plane[2] +
    point.w * plane[3]
  if (points.every((point) => distance(point) >= 0)) return points
  const result: THREE.Vector4[] = []
  let previous = points.at(-1)
  if (previous === undefined) return result
  let previousDistance = distance(previous)
  for (const point of points) {
    const currentDistance = distance(point)
    if (currentDistance >= 0 !== previousDistance >= 0)
      result.push(
        previous
          .clone()
          .lerp(point, previousDistance / (previousDistance - currentDistance)),
      )
    if (currentDistance >= 0) result.push(point)
    previous = point
    previousDistance = currentDistance
  }
  return result
}

/**
 * 将信息牌单位矩形投影到屏幕坐标多边形字符串。
 * @param matrix 模型视图投影矩阵
 * @param width 视口宽度
 * @param height 视口高度
 */
export function projectPanel(
  matrix: THREE.Matrix4,
  width: number,
  height: number,
): string {
  let points = [
    new THREE.Vector4(-0.5, -0.5, 0, 1),
    new THREE.Vector4(0.5, -0.5, 0, 1),
    new THREE.Vector4(0.5, 0.5, 0, 1),
    new THREE.Vector4(-0.5, 0.5, 0, 1),
  ].map((point) => point.applyMatrix4(matrix))
  for (const plane of PLANES) points = clip(points, plane)
  if (points.length < 3 || points.some((point) => point.w <= 0)) return ''
  return points
    .map(
      (point) =>
        `${(((point.x / point.w) * 0.5 + 0.5) * width).toFixed(3)},${((0.5 - (point.y / point.w) * 0.5) * height).toFixed(3)}`,
    )
    .join(' ')
}

const MAX_MITER = 4 // 多边形外扩时的最大斜接倍数

/**
 * 将屏幕多边形每条边向外平移指定像素。
 * @param points 空格分隔的屏幕坐标顶点串
 * @param px 外扩像素值
 */
export function expandPolygon(points: string, px: number): string {
  if (points === '') return ''
  const vertices = points.split(' ').map((pair) => {
    const [x = 0, y = 0] = pair.split(',').map(Number)
    return new THREE.Vector2(x, y)
  })
  let area = 0
  vertices.forEach((point, index) => {
    const next = vertices[(index + 1) % vertices.length] ?? point
    area += point.x * next.y - next.x * point.y
  })
  const outward = area >= 0 ? 1 : -1
  /**
   * 计算有向边的单位外法向量。
   * @param from 边的起点
   * @param to 边的终点
   */
  const normalOf = (from: THREE.Vector2, to: THREE.Vector2): THREE.Vector2 =>
    new THREE.Vector2(to.y - from.y, from.x - to.x)
      .normalize()
      .multiplyScalar(outward)
  return vertices
    .map((point, index) => {
      const prev = vertices[(index + vertices.length - 1) % vertices.length]
      const next = vertices[(index + 1) % vertices.length]
      if (prev === undefined || next === undefined) return point
      const n1 = normalOf(prev, point)
      const n2 = normalOf(point, next)
      const miter = Math.min(1 / Math.max(1 + n1.dot(n2), 1e-6), MAX_MITER)
      return n1
        .add(n2)
        .multiplyScalar(px * miter)
        .add(point)
    })
    .map((point) => `${point.x.toFixed(3)},${point.y.toFixed(3)}`)
    .join(' ')
}
