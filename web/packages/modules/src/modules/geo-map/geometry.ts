/** @fileoverview 离线地图区域解析与经纬度投影计算，支持全局视野与局部适配。 */
import {
  readArray,
  readNumber,
  readRecord,
  readText,
} from '../../shared/config'

const DEGREE = Math.PI / 180 // 角度转弧度系数
/** 将经纬度转换为画布平面坐标的投影函数。 */
type Projector = (lng: number, lat: number) => { x: number; y: number }
/** 经纬度二元组。 */
type Coordinate = [number, number]

/**
 * 将纬度转换为投影纵坐标值。
 * @param value 纬度值
 */
function latitudeY(value: number): number {
  const bounded = Math.max(-80, Math.min(80, value))
  return Math.log(Math.tan(Math.PI / 4 + (bounded * DEGREE) / 2)) / DEGREE
}

/**
 * 按全局中心与缩放参数将经纬度投影为画布坐标。
 * @param lng 经度
 * @param lat 纬度
 * @param config 地图配置
 */
export function project(
  lng: number,
  lat: number,
  config: Record<string, unknown>,
) {
  const scale = 7 * Math.max(0.5, Math.min(3, readNumber(config.zoom, 1.5)))
  return {
    x: 500 + (lng - readNumber(config.centerLng, 104)) * scale,
    y:
      330 +
      (latitudeY(readNumber(config.centerLat, 35.5)) - latitudeY(lat)) * scale,
  }
}

/**
 * 从原始输入解析合法的经纬度坐标点。
 * @param raw 原始坐标数据
 */
function coordinate(raw: unknown): Coordinate | null {
  const [x, y] = readArray(raw)
  return typeof x === 'number' &&
    Number.isFinite(x) &&
    typeof y === 'number' &&
    Number.isFinite(y)
    ? [x, y]
    : null
}

/**
 * 从地理要素集合中解析区域边界与中心点。
 * @param raw 原始地理要素集合
 */
function regionsOf(raw: unknown) {
  return readArray(readRecord(raw).features).map((rawFeature, index) => {
    const feature = readRecord(rawFeature)
    const props = readRecord(feature.properties)
    const geometry = readRecord(feature.geometry)
    const polygons =
      geometry.type === 'Polygon'
        ? [geometry.coordinates]
        : readArray(geometry.coordinates)
    const rings = polygons
      .flatMap((polygon) =>
        readArray(polygon).map((ring) =>
          readArray(ring)
            .map(coordinate)
            .filter((point) => point !== null),
        ),
      )
      .filter((ring) => ring.length >= 3)
    const id = props.adcode ?? feature.id
    return {
      key:
        typeof id === 'number' || typeof id === 'string'
          ? String(id)
          : readText(props.name, String(index)),
      name: readText(props.name),
      rings,
      center: coordinate(props.center),
    }
  })
}

/** 解析后的区域数据。 */
type Region = ReturnType<typeof regionsOf>[number]

/**
 * 根据区域轮廓点生成按明暗分组的侧壁路径片段。
 * @param points 轮廓顶点坐标列表
 * @param walls 分组后的侧壁路径输出数组
 */
function wallSegments(points: ReturnType<Projector>[], walls: string[]): void {
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length]
    if (!q) return
    const dx = q.x - p.x
    const dy = q.y - p.y
    const shade = Math.min(
      3,
      Math.floor(2 + (2 * dx) / (Math.hypot(dx, dy) || 1)),
    )
    const start = p.x.toFixed(2) + ',' + p.y.toFixed(2)
    const edge = dx.toFixed(2) + ',' + dy.toFixed(2)
    const back = (-dx).toFixed(2) + ',' + (-dy).toFixed(2)
    walls[shade] += 'M' + start + 'l' + edge + 'v22l' + back + 'Z'
  })
}

/**
 * 将区域列表投影为可供渲染的视图对象集合。
 * @param regions 区域数据列表
 * @param locate 坐标投影函数
 * @param extrude 是否生成侧壁路径
 */
function views(regions: Region[], locate: Projector, extrude = false) {
  return regions.map(({ key, name, center, rings }) => {
    const walls = ['', '', '', '']
    const path = rings
      .map((ring) => {
        const points = ring.map((coord) => locate(...coord))
        if (extrude) wallSegments(points, walls)
        return (
          'M' +
          points
            .map(({ x, y }) => x.toFixed(2) + ',' + y.toFixed(2))
            .join('L') +
          'Z'
        )
      })
      .join('')
    return {
      key,
      name,
      center: center && locate(...center),
      path,
      walls: walls
        .map((d, shade) => ({ d, light: 18 + 8 * shade }))
        .filter((wall) => wall.d !== ''),
    }
  })
}

/**
 * 生成等比适配选定区域范围的投影函数。
 * @param regions 需要适配的区域列表
 * @param config 地图视野配置
 */
function fittedProjection(
  regions: Region[],
  config: Record<string, unknown>,
): Projector {
  const radians = readNumber(config.bearing, 0) * DEGREE
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const tilt = config.relief === true ? 0.6 : 1
  /**
   * 将经纬度映射至旋转与俯视后的平面坐标。
   * @param lng 经度
   * @param lat 纬度
   */
  const plane: Projector = (lng, lat) => {
    const north = latitudeY(lat)
    return { x: lng * cos + north * sin, y: (lng * sin - north * cos) * tilt }
  }
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity
  for (const region of regions)
    for (const ring of region.rings)
      for (const point of ring) {
        const { x, y } = plane(...point)
        left = Math.min(left, x)
        right = Math.max(right, x)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
      }
  const scale = Math.min(
    856 / Math.max(0.01, right - left),
    446 / Math.max(0.01, bottom - top),
  )
  return (lng, lat) => {
    const { x, y } = plane(lng, lat)
    return {
      x: 500 + (x - (left + right) / 2) * scale,
      y: 324 + (y - (top + bottom) / 2) * scale,
    }
  }
}

/**
 * 构建包含坐标投影、目标区域与周边轮廓的地图场景。
 * @param raw 内置地理要素集合
 * @param config 地图配置
 */
export function mapScene(raw: unknown, config: Record<string, unknown>) {
  const country = regionsOf(raw)
  const supplied = regionsOf(config.boundaries).filter(
    (region) => region.rings.length > 0,
  )
  const selected =
    config.focusRegion === true
      ? country.filter(
          (region) =>
            region.name &&
            region.name === config.highlightRegion &&
            region.rings.length,
        )
      : []
  const local = supplied.length ? supplied : selected
  const locate: Projector = local.length
    ? fittedProjection(local, config)
    : (lng, lat) => project(lng, lat, config)
  return {
    locate,
    regions: views(
      local.length ? local : country,
      locate,
      config.relief === true,
    ),
    context:
      local.length && config.relief === true ? views(country, locate) : [],
  }
}

/**
 * 解析并投影地图区域视图列表。
 * @param raw 内置地理要素集合
 * @param config 地图配置
 */
export function regionViews(raw: unknown, config: Record<string, unknown>) {
  return mapScene(raw, config).regions
}
