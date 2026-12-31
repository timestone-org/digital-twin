/** @fileoverview 场景能量流层，负责沿锚点路径渲染管线与循环流动粒子。 */
import type { TwinAnchor, TwinFlowLink, TwinFlowValues } from '@dt/twin-config'
import { flowKindColor, flowKindToken, toFiniteNumber } from '@dt/twin-config'
import * as THREE from 'three'

import { curveMidpoint, flowPathPointsOf } from './distanceBasis'
import { distanceResolver, type DistanceContext } from './distanceContext'
import { resolveVisibility } from './distanceRules'
import { resolveColorSpec } from './themeColor'

const INACTIVE_COLOR = '#6b7686' // 停流状态的灰显颜色
const STALE_COLOR_TOKEN = '--state-offline' // 陈旧态混合使用的主题色变量
const INACTIVE_OPACITY = 0.12 // 停流状态的不透明度
const STALE_OPACITY_SCALE = 0.5 // 陈旧态不透明度缩放因子
const STALE_COLOR_BLEND = 0.5 // 陈旧态向离线色混合的比例
const TUBE_OPACITY = 0.28 // 正常管线基准不透明度
const PARTICLE_OPACITY = 0.95 // 正常粒子基准不透明度
const TUBE_RADIAL_SEGMENTS = 6 // 管线截面分段数
const PARTICLE_SEGMENTS_H = 8 // 粒子球体水平分段数
const PARTICLE_SEGMENTS_V = 6 // 粒子球体垂直分段数
const TUBE_SEGMENTS_PER_POINT = 12 // 管线每途经点对应的细分段数
const MAX_TUBE_SEGMENTS = 240 // 管线路径细分段数上限
const TUBE_RADIUS_RATIO = 0.0025 // 管线基准半径相对模型对角线比例
const MIN_TUBE_RADIUS = 0.006 // 管线最小半径
const MAX_TUBE_RADIUS = 0.25 // 管线最大半径
const PARTICLE_RADIUS_RATIO = 2.2 // 粒子半径相对管线半径倍数
const PARTICLES_PER_UNIT = 0.25 // 单位路径长度对应的粒子数量
const MIN_PARTICLES = 4 // 单条流最少粒子数
const MAX_PARTICLES = 40 // 单条流最多粒子数
const SPEED_RATIO = 0.12 // 基准流速相对模型对角线的比例
const MAX_STEP_SECONDS = 0.1 // 单帧动画推进的最大秒数
const FLOW_RENDER_ORDER = 910 // 能量流渲染排序值
const INACTIVE_TEXTS = new Set(['', '0', 'false', 'off', 'no']) // 判定为停流的文本取值集合

/** 单条能量流的场景对象与运行状态。 */
interface FlowEntry {
  flow: TwinFlowLink
  curve: THREE.CatmullRomCurve3
  /** 路径总长度。 */
  length: number
  tube: THREE.Mesh
  tubeMaterial: THREE.MeshBasicMaterial
  /** 流动粒子对象集合。 */
  particles: THREE.Mesh[]
  particleMaterial: THREE.MeshBasicMaterial
  color: THREE.Color
  staleColor: THREE.Color
  /** 粒子循环相位，范围 [0, 1)。 */
  phase: number
  /** 带符号的速度因子，范围 [-1, 1]。 */
  speed: number
  active: boolean
  /** 实时值是否过期或断连。 */
  stale: boolean
  /** 距离规则计算的不透明度系数。 */
  distanceOpacity: number
  /** 用于距离判定的路径中点。 */
  midpoint: THREE.Vector3
}

/**
 * 将数值限制在给定闭区间内。
 * @param value 待限制数值
 * @param low 下界
 * @param high 上界
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 将相位归一化至 [0, 1) 区间。
 * @param value 原始相位值
 */
function wrap01(value: number): number {
  return ((value % 1) + 1) % 1
}

/**
 * 根据路径长度计算粒子数量。
 * @param length 路径总长度
 */
function particleCountOf(length: number): number {
  return clamp(
    Math.ceil(length * PARTICLES_PER_UNIT),
    MIN_PARTICLES,
    MAX_PARTICLES,
  )
}

/**
 * 计算管线几何沿着路径的细分段数。
 * @param curve 路径曲线
 */
function tubeSegmentsOf(curve: THREE.CatmullRomCurve3): number {
  return Math.min(
    curve.points.length * TUBE_SEGMENTS_PER_POINT,
    MAX_TUBE_SEGMENTS,
  )
}

/**
 * 将原始激活值解析为是否在流状态。
 * @param raw 原始激活值
 */
function isActive(raw: unknown): boolean {
  if (raw === undefined || raw === null) return true
  if (typeof raw === 'string') {
    return !INACTIVE_TEXTS.has(raw.trim().toLowerCase())
  }
  if (typeof raw === 'number') return Number.isFinite(raw) && raw !== 0
  return Boolean(raw)
}

/**
 * 将流动强度转换为带方向的速度因子。
 * @param intensity 流动强度
 * @param reversible 是否允许反向流动
 */
function speedFactorOf(intensity: number, reversible: boolean): number {
  if (intensity < 0 && !reversible) return 0
  const magnitude = Math.min(Math.abs(intensity), 1)
  return intensity < 0 ? -magnitude : magnitude
}

/**
 * 规整单帧推进的时间步长。
 * @param deltaSeconds 原始帧间隔秒数
 */
function usableStep(deltaSeconds: number): number {
  if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return 0
  return Math.min(deltaSeconds, MAX_STEP_SECONDS)
}

/**
 * 按当前相位等距排布能量流粒子位置。
 * @param entry 能量流条目
 */
function placeParticles(entry: FlowEntry): void {
  const count = entry.particles.length
  entry.particles.forEach((particle, index) => {
    const at = wrap01(index / count + entry.phase)
    particle.position.copy(entry.curve.getPointAt(at))
  })
}

/**
 * 根据激活、陈旧与距离淡出状态刷新管线和粒子外观。
 * @param entry 能量流条目
 */
function applyTone(entry: FlowEntry): void {
  const fade = entry.distanceOpacity
  if (!entry.active) {
    entry.tubeMaterial.opacity = INACTIVE_OPACITY * fade
    entry.particleMaterial.opacity = INACTIVE_OPACITY * fade
    entry.tubeMaterial.color.set(INACTIVE_COLOR)
    entry.particleMaterial.color.set(INACTIVE_COLOR)
    return
  }
  if (entry.stale) {
    entry.tubeMaterial.opacity = TUBE_OPACITY * STALE_OPACITY_SCALE * fade
    entry.particleMaterial.opacity =
      PARTICLE_OPACITY * STALE_OPACITY_SCALE * fade
    entry.tubeMaterial.color
      .copy(entry.color)
      .lerp(entry.staleColor, STALE_COLOR_BLEND)
    entry.particleMaterial.color
      .copy(entry.color)
      .lerp(entry.staleColor, STALE_COLOR_BLEND)
    return
  }
  entry.tubeMaterial.opacity = TUBE_OPACITY * fade
  entry.particleMaterial.opacity = PARTICLE_OPACITY * fade
  entry.tubeMaterial.color.copy(entry.color)
  entry.particleMaterial.color.copy(entry.color)
}

/** 三维场景中的能量流层，负责创建、更新与销毁管线及流动粒子。 */
export class FlowLayer {
  readonly group = new THREE.Group()
  private readonly host: HTMLElement | null
  private entries: FlowEntry[] = []
  /** 共用粒子球体几何。 */
  private particleGeometry: THREE.SphereGeometry | null = null
  private tubeRadius = MIN_TUBE_RADIUS
  /** 基准世界流速。 */
  private speedUnits = SPEED_RATIO

  /**
   * 初始化能量流层并绑定主题宿主元素。
   * @param host 宿主容器元素
   */
  constructor(host: HTMLElement | null) {
    this.host = host
    this.group.name = 'twin-flows'
  }

  /**
   * 根据配置重建所有有效可见的能量流。
   * @param flows 能量流配置列表
   * @param anchors 锚点配置列表
   */
  build(flows: readonly TwinFlowLink[], anchors: readonly TwinAnchor[]): void {
    this.clear()
    const anchorById = new Map(anchors.map((anchor) => [anchor.id, anchor]))
    const routes = flows
      .filter((flow) => flow.visibility.visible)
      .map((flow) => ({ flow, points: flowPathPointsOf(flow, anchorById) }))
      .filter((route) => route.points.length >= 2)
    if (routes.length === 0) return
    const geometry = new THREE.SphereGeometry(
      1,
      PARTICLE_SEGMENTS_H,
      PARTICLE_SEGMENTS_V,
    )
    this.particleGeometry = geometry
    for (const route of routes) {
      this.entries.push(this.createEntry(route.flow, route.points, geometry))
    }
  }

  /**
   * 根据实时值更新各能量流的流速、激活态与陈旧态外观。
   * @param values 能量流实时值映射
   */
  setValues(values: TwinFlowValues): void {
    for (const entry of this.entries) {
      const value = values[entry.flow.id]
      if (value === undefined) {
        entry.active = true
        entry.stale = false
        entry.speed = 0
      } else if (value.state === 'pending' || value.state === 'error') {
        entry.active = false
        entry.stale = false
        entry.speed = 0
      } else {
        const intensity = toFiniteNumber(value.intensity) ?? 0
        entry.active = isActive(value.active)
        entry.stale = value.isStale === true
        entry.speed =
          entry.active && !entry.stale
            ? speedFactorOf(intensity, entry.flow.reversible)
            : 0
      }
      entry.tube.userData.stale = entry.stale
      applyTone(entry)
    }
  }

  /**
   * 按模型体量调整管线粗细、粒子大小与基准流速。
   * @param modelDiagonal 模型包围盒对角线长度
   */
  setWorldScale(modelDiagonal: number): void {
    const usable =
      Number.isFinite(modelDiagonal) && modelDiagonal > 0 ? modelDiagonal : 1
    const radius = clamp(
      usable * TUBE_RADIUS_RATIO,
      MIN_TUBE_RADIUS,
      MAX_TUBE_RADIUS,
    )
    const speed = usable * SPEED_RATIO
    if (radius === this.tubeRadius && speed === this.speedUnits) return
    this.tubeRadius = radius
    this.speedUnits = speed
    for (const entry of this.entries) this.applyEntryScale(entry)
  }

  /**
   * 按当前取景距离更新能量流显隐与淡出效果。
   * @param context 当前帧相机与轨道中心上下文
   */
  applyDistance(context: DistanceContext): void {
    for (const entry of this.entries) {
      const state = resolveVisibility(
        entry.flow.visibility,
        distanceResolver(context, entry.midpoint, null),
      )
      entry.tube.visible = state.visible
      for (const particle of entry.particles) particle.visible = state.visible
      entry.distanceOpacity = state.opacity
      applyTone(entry)
    }
  }

  /**
   * 推进能量流粒子动画进度。
   * @param deltaSeconds 距上一帧的秒数
   */
  update(deltaSeconds: number): void {
    const step = usableStep(deltaSeconds)
    if (step === 0) return
    for (const entry of this.entries) {
      if (entry.speed === 0) continue
      const advance = (this.speedUnits * entry.speed * step) / entry.length
      entry.phase = wrap01(entry.phase + advance)
      placeParticles(entry)
    }
  }

  /** 销毁能量流层并释放全部关联资源。 */
  dispose(): void {
    this.clear()
  }

  /**
   * 创建单条能量流的管线与粒子对象。
   * @param flow 能量流配置
   * @param points 路径途经点列表
   * @param particleGeometry 共用粒子球体几何
   */
  private createEntry(
    flow: TwinFlowLink,
    points: THREE.Vector3[],
    particleGeometry: THREE.SphereGeometry,
  ): FlowEntry {
    const curve = new THREE.CatmullRomCurve3(points)
    const color = this.colorOf(flow.kind)
    const staleColor =
      resolveColorSpec(STALE_COLOR_TOKEN, this.host) ??
      new THREE.Color(INACTIVE_COLOR)
    const tubeMaterial = new THREE.MeshBasicMaterial({
      color: color.clone(),
      transparent: true,
      opacity: TUBE_OPACITY,
      depthWrite: false,
    })
    const particleMaterial = new THREE.MeshBasicMaterial({
      color: color.clone(),
      transparent: true,
      opacity: PARTICLE_OPACITY,
      depthTest: false,
    })
    const tube = new THREE.Mesh(new THREE.BufferGeometry(), tubeMaterial)
    tube.renderOrder = FLOW_RENDER_ORDER
    const particles = makeParticles(
      particleCountOf(curve.getLength()),
      particleGeometry,
      particleMaterial,
    )
    this.group.add(tube, ...particles)
    const entry: FlowEntry = {
      flow,
      curve,
      length: curve.getLength(),
      tube,
      tubeMaterial,
      particles,
      particleMaterial,
      color,
      staleColor,
      phase: 0,
      speed: 0,
      active: true,
      stale: false,
      distanceOpacity: 1,
      midpoint: curveMidpoint(curve),
    }
    this.applyEntryScale(entry)
    placeParticles(entry)
    return entry
  }

  /**
   * 按当前基准尺寸与线宽因子重建管线几何并缩放粒子。
   * @param entry 能量流条目
   */
  private applyEntryScale(entry: FlowEntry): void {
    const radius = this.tubeRadius * entry.flow.width
    entry.tube.geometry.dispose()
    entry.tube.geometry = new THREE.TubeGeometry(
      entry.curve,
      tubeSegmentsOf(entry.curve),
      radius,
      TUBE_RADIAL_SEGMENTS,
      false,
    )
    const particleRadius = radius * PARTICLE_RADIUS_RATIO
    for (const particle of entry.particles) {
      particle.scale.setScalar(particleRadius)
    }
  }

  /**
   * 解析指定能量流种类对应的主题或默认颜色。
   * @param kind 能量流种类标识
   */
  private colorOf(kind: string): THREE.Color {
    const token = flowKindToken(kind)
    const themed = token === null ? null : resolveColorSpec(token, this.host)
    return themed ?? new THREE.Color(flowKindColor(kind))
  }

  /** 清理全部能量流对象及其几何与材质资源。 */
  private clear(): void {
    for (const entry of this.entries) {
      this.group.remove(entry.tube, ...entry.particles)
      entry.tube.geometry.dispose()
      entry.tubeMaterial.dispose()
      entry.particleMaterial.dispose()
    }
    this.particleGeometry?.dispose()
    this.particleGeometry = null
    this.entries = []
  }
}

/**
 * 创建指定数量的流动粒子网格对象。
 * @param count 粒子数量
 * @param geometry 共用球体几何
 * @param material 共用粒子材质
 */
function makeParticles(
  count: number,
  geometry: THREE.SphereGeometry,
  material: THREE.MeshBasicMaterial,
): THREE.Mesh[] {
  const particles: THREE.Mesh[] = []
  for (let index = 0; index < count; index += 1) {
    const particle = new THREE.Mesh(geometry, material)
    particle.renderOrder = FLOW_RENDER_ORDER + 1
    particles.push(particle)
  }
  return particles
}
