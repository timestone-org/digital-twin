/** @fileoverview 透明静态网格的三角形索引排序与几何资源归属管理。 */
import * as THREE from 'three'

const MAX_SORTED_TRIANGLES = 20_000 // 允许排序的最大三角形数

/** 索引绘制区间。 */
interface SortRange {
  start: number
  count: number
}

/** 参与深度排序的三角形元数据。 */
interface Triangle {
  a: number
  b: number
  c: number
  order: number
  center: THREE.Vector3
  depth: number
}

/** 绑定到绘制区间的三角形列表。 */
interface TriangleRange {
  start: number
  triangles: Triangle[]
}

/** 网格顶点位置属性类型。 */
type PositionAttribute =
  THREE.BufferAttribute | THREE.InterleavedBufferAttribute

/**
 * 判断网格是否包含变形或实例化特性。
 * @param mesh 待检测的网格对象
 */
function isDeformed(mesh: THREE.Mesh): boolean {
  return (
    mesh instanceof THREE.SkinnedMesh ||
    mesh instanceof THREE.InstancedMesh ||
    mesh instanceof THREE.BatchedMesh ||
    (mesh.morphTargetInfluences?.length ?? 0) > 0 ||
    Object.values(mesh.geometry.morphAttributes).some(
      (attributes) => (attributes?.length ?? 0) > 0,
    )
  )
}

/**
 * 校验网格索引数据是否合法且不越界。
 * @param mesh 目标网格对象
 * @param position 顶点位置属性
 */
function validIndices(mesh: THREE.Mesh, position: PositionAttribute): boolean {
  const index = mesh.geometry.index
  if (index === null) return true
  if (index.itemSize !== 1 || index.normalized || !isIndexArray(index.array))
    return false
  for (let offset = 0; offset < index.count; offset += 1) {
    const vertex = index.getX(offset)
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= position.count)
      return false
  }
  return true
}

/**
 * 判断类型化数组是否为无符号整数索引数组。
 * @param array 待检查的数组
 */
function isIndexArray(array: THREE.TypedArray): boolean {
  return (
    array instanceof Uint8Array ||
    array instanceof Uint16Array ||
    array instanceof Uint32Array
  )
}

/**
 * 校验顶点位置属性是否有效。
 * @param position 待校验的位置属性
 */
function validPosition(
  position: PositionAttribute | undefined,
): position is PositionAttribute {
  return (
    position !== undefined &&
    position.itemSize >= 3 &&
    Number.isInteger(position.count) &&
    position.count > 0
  )
}

/**
 * 校验绘制区间起止值是否合法。
 * @param range 绘制区间
 */
function validRange(range: SortRange): boolean {
  return (
    Number.isInteger(range.start) &&
    range.start >= 0 &&
    (Number.isInteger(range.count) || range.count === Infinity) &&
    range.count >= 0
  )
}

/**
 * 计算网格可安全排序的绘制区间集合。
 * @param mesh 目标网格对象
 * @param count 顶点或索引总数
 */
function drawRanges(mesh: THREE.Mesh, count: number): SortRange[] | null {
  const { geometry } = mesh
  const draw = geometry.drawRange
  if (!validRange(draw)) return null
  const groups =
    Array.isArray(mesh.material) && geometry.groups.length > 0
      ? geometry.groups
      : [{ start: 0, count }]
  const ranges: SortRange[] = []
  for (const group of groups) {
    if (!validRange(group)) return null
    const start = Math.max(draw.start, group.start)
    const end = Math.min(
      count,
      draw.start + draw.count,
      group.start + group.count,
    )
    if (end <= start) continue
    if (start % 3 !== 0 || end % 3 !== 0) return null
    ranges.push({ start, count: end - start })
  }
  ranges.sort((left, right) => left.start - right.start)
  return rangesOverlap(ranges) ? null : ranges
}

/**
 * 判断已排序的绘制区间之间是否存在重叠。
 * @param ranges 按起点排序的区间数组
 */
function rangesOverlap(ranges: readonly SortRange[]): boolean {
  for (let offset = 1; offset < ranges.length; offset += 1) {
    const previous = ranges[offset - 1]
    const current = ranges[offset]
    if (
      previous !== undefined &&
      current !== undefined &&
      previous.start + previous.count > current.start
    )
      return true
  }
  return false
}

/**
 * 提取指定绘制区间内的三角形记录。
 * @param index 几何索引属性
 * @param range 绘制区间
 */
function trianglesOf(
  index: THREE.BufferAttribute,
  range: SortRange,
): TriangleRange {
  const triangles: Triangle[] = []
  for (
    let offset = range.start;
    offset < range.start + range.count;
    offset += 3
  ) {
    triangles.push({
      a: index.getX(offset),
      b: index.getX(offset + 1),
      c: index.getX(offset + 2),
      order: offset,
      center: new THREE.Vector3(),
      depth: 0,
    })
  }
  return { start: range.start, triangles }
}

/**
 * 获取顶点位置属性的当前版本号。
 * @param position 顶点位置属性
 */
function positionVersion(position: PositionAttribute): number {
  return position instanceof THREE.InterleavedBufferAttribute
    ? position.data.version
    : position.version
}

/**
 * 计算并更新单个三角形的几何中心。
 * @param triangle 目标三角形记录
 * @param position 顶点位置属性
 */
function centerOf(triangle: Triangle, position: PositionAttribute): void {
  const { a, b, c } = triangle
  triangle.center.set(
    (position.getX(a) + position.getX(b) + position.getX(c)) / 3,
    (position.getY(a) + position.getY(b) + position.getY(c)) / 3,
    (position.getZ(a) + position.getZ(b) + position.getZ(c)) / 3,
  )
}

/**
 * 按视线方向深度重排单个区间内的三角形索引。
 * @param range 三角形区间数据
 * @param index 目标索引属性
 * @param direction 模型空间视线方向
 */
function sortRange(
  range: TriangleRange,
  index: THREE.BufferAttribute,
  direction: THREE.Vector3,
): boolean {
  for (const triangle of range.triangles)
    triangle.depth = direction.dot(triangle.center)
  range.triangles.sort(
    (left, right) => left.depth - right.depth || left.order - right.order,
  )
  let changed = false
  for (const [offset, triangle] of range.triangles.entries()) {
    const start = range.start + offset * 3
    changed = writeTriangle(index, start, triangle) || changed
  }
  return changed
}

/**
 * 将单个三角形顶点索引写入目标缓冲区位置。
 * @param index 目标索引属性
 * @param start 写入起始偏移
 * @param triangle 三角形顶点数据
 */
function writeTriangle(
  index: THREE.BufferAttribute,
  start: number,
  triangle: Triangle,
): boolean {
  if (
    index.getX(start) === triangle.a &&
    index.getX(start + 1) === triangle.b &&
    index.getX(start + 2) === triangle.c
  )
    return false
  index.setX(start, triangle.a)
  index.setX(start + 1, triangle.b)
  index.setX(start + 2, triangle.c)
  return true
}

/**
 * 按视线方向重排所有区间内的三角形索引。
 * @param ranges 三角形区间集合
 * @param index 目标索引属性
 * @param direction 模型空间视线方向
 * @param position 变更后的顶点位置属性
 */
function sortRanges(
  ranges: readonly TriangleRange[],
  index: THREE.BufferAttribute,
  direction: THREE.Vector3,
  position: PositionAttribute | null,
): boolean {
  let changed = false
  for (const range of ranges) {
    if (position !== null)
      for (const triangle of range.triangles) centerOf(triangle, position)
    changed = sortRange(range, index, direction) || changed
  }
  return changed
}

/**
 * 获取对象当前的渲染前回调引用。
 * @param owner 持有渲染前回调的对象
 */
function beforeRenderOf(owner: {
  onBeforeRender: THREE.Mesh['onBeforeRender']
}): THREE.Mesh['onBeforeRender'] {
  return owner.onBeforeRender
}

/** 透明静态网格索引排序器，管理克隆几何与渲染前排序生命周期。 */
export class TransparentGeometry {
  private readonly original: THREE.BufferGeometry
  private readonly previous: THREE.Mesh['onBeforeRender']
  private readonly cloned: THREE.BufferGeometry | null
  private readonly ranges: TriangleRange[] = []
  private readonly modelView = new THREE.Matrix4()
  private readonly direction = new THREE.Vector3()
  private readonly lastDirection = new THREE.Vector3(NaN, NaN, NaN)
  private lastPosition: PositionAttribute | null = null
  private lastVersion = -1
  private disposed = false
  /**
   * 拦截主视图渲染前回调并触发索引排序。
   * @param parameters 渲染前回调参数
   */
  private readonly beforeRender: THREE.Mesh['onBeforeRender'] = (
    ...parameters
  ) => {
    this.previous.call(this.mesh, ...parameters)
    if (parameters[0].getRenderTarget() !== null) return
    this.sort(parameters[2])
  }

  /**
   * 判断网格是否支持透明三角形索引排序。
   * @param mesh 待检测的网格对象
   */
  static supports(mesh: THREE.Mesh): boolean {
    if (isDeformed(mesh)) return false
    const position = mesh.geometry.getAttribute('position')
    if (!validPosition(position)) return false
    const count = mesh.geometry.index?.count ?? position.count
    if (count % 3 !== 0 || count / 3 > MAX_SORTED_TRIANGLES || count === 0)
      return false
    return validIndices(mesh, position) && drawRanges(mesh, count) !== null
  }

  /**
   * 为支持的网格挂载透明三角形索引排序。
   * @param mesh 目标网格对象
   */
  constructor(private readonly mesh: THREE.Mesh) {
    this.original = mesh.geometry
    this.previous = beforeRenderOf(mesh)
    this.cloned = TransparentGeometry.supports(mesh)
      ? mesh.geometry.clone()
      : null
    if (this.cloned === null) return
    const position = this.cloned.getAttribute('position')
    if (this.cloned.index === null)
      this.cloned.setIndex(
        Array.from({ length: position.count }, (_, offset) => offset),
      )
    const index = this.cloned.index
    if (index === null) return
    const ranges = drawRanges(mesh, index.count) ?? []
    this.ranges.push(...ranges.map((range) => trianglesOf(index, range)))
    mesh.geometry = this.cloned
    mesh.onBeforeRender = this.beforeRender
  }

  /**
   * 按相机方向更新网格索引排序。
   * @param camera 当前渲染相机
   */
  private sort(camera: THREE.Camera): void {
    const geometry = this.activeGeometry()
    if (geometry === null) return
    const position = geometry.getAttribute('position')
    const index = geometry.index
    if (position === undefined || index === null) return
    this.modelView.multiplyMatrices(
      camera.matrixWorldInverse,
      this.mesh.matrixWorld,
    )
    const elements = this.modelView.elements
    this.direction.set(elements[2], elements[6], elements[10])
    const version = positionVersion(position)
    const positionChanged =
      this.lastPosition !== position || this.lastVersion !== version
    if (!positionChanged && this.lastDirection.equals(this.direction)) return
    const changed = sortRanges(
      this.ranges,
      index,
      this.direction,
      positionChanged ? position : null,
    )
    if (changed) index.needsUpdate = true
    this.lastPosition = position
    this.lastVersion = version
    this.lastDirection.copy(this.direction)
  }

  /** 获取当前仍归属本排序器的活动几何体。 */
  private activeGeometry(): THREE.BufferGeometry | null {
    return this.disposed || this.mesh.geometry !== this.cloned
      ? null
      : this.cloned
  }

  /** 还原原始几何与回调并释放克隆资源。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.mesh.geometry === this.cloned) this.mesh.geometry = this.original
    if (this.mesh.onBeforeRender === this.beforeRender)
      this.mesh.onBeforeRender = this.previous
    this.cloned?.dispose()
    this.ranges.length = 0
  }
}
