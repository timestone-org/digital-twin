/** @fileoverview 模型特效包的数据结构定义与严格运行时解析器。 */
import type {
  EffectPluginRuntime,
  EffectPluginSource,
  ModelEffectV2PluginFileStamp,
} from '@dt/contracts'
import type { Vec3 } from '@dt/twin-config'

import type { EffectPluginInstanceSpec } from './pluginTypes'

/** 特效整体坐标变换配置。 */
export interface EffectCoordTransform {
  position: Vec3
  rotation: Vec3
  scale: number
}

/** 特效可驱动变量定义。 */
export interface EffectVariableSpec {
  key: string
  label: string
  unit: string
  kind: 'number' | 'boolean' | 'enum'
  defaultValue: number
  min: number | null
  max: number | null
  step: number | null
  description: string
}

/** 单个材质的视觉覆盖属性。 */
export interface EffectMaterialOverride {
  color?: string
  metalness?: number
  roughness?: number
  emissive?: string
  emissiveIntensity?: number
}

/** 全息底座主题色板配置。 */
export interface EffectFloorPalette {
  gridPrimary: string
  gridSecondary: string
  ringColor: string
  frameColor: string
}

/** 模型视觉主题配置。 */
export interface EffectThemeSpec {
  key: string
  label: string
  swatch: string
  brushedMetalMaterials: readonly string[]
  materialOverrides: Readonly<Record<string, EffectMaterialOverride>>
  floorPalette: EffectFloorPalette | null
}

/** 模型外壳透视配置。 */
export interface EffectXraySpec {
  shellNodeNames: readonly string[]
  shellOpacity: number
  wireframeColor: string
  wireframeOpacity: number
  wireframeThresholdAngle: number
}

/** 特效预览相机预设配置。 */
export interface EffectCameraPresetSpec {
  key: string
  label: string
  position: Vec3
  target: Vec3
  fov: number
}

/** 工况条件比较运算符。 */
export type EffectScenarioOperator = 'gt' | 'gte' | 'lt' | 'lte'

/** 单条工况匹配条件。 */
export interface EffectScenarioCondition {
  var: string
  op: EffectScenarioOperator
  value: number
}

/** 运行工况规则与图层显隐预设。 */
export interface EffectScenarioSpec {
  key: string
  label: string
  color: string
  description: string
  all: readonly EffectScenarioCondition[]
  any: readonly EffectScenarioCondition[]
  layerOverrides: Readonly<Record<string, boolean>>
  // 标记是否参与运行态自动工况匹配
  autoMatch?: boolean
}

/** 气流单条流线配置。 */
export interface AirflowStreamlineSpec {
  points: readonly Vec3[]
  radius: number
  phase: number
  speedMul: number
  branch: 'main' | 'fresh' | 'exhaust'
}

/** 气流局部旋涡区域配置。 */
export interface AirflowSwirlSpec {
  xMin: number
  xMax: number
  center: Vec3
  radius: number
  strength: number
}

/** 气流方向箭头分段配置。 */
export interface AirflowChevronSegmentSpec {
  points: readonly Vec3[]
  count: number
  size: number
  colorMode: 'intake' | 'cool' | 'heat' | 'outlet'
  branch: 'supply' | 'return' | 'fresh' | 'exhaust'
}

/** 气流图层完整配置。 */
export interface AirflowLayerSpec {
  key: string
  label: string
  kind: 'airflow'
  defaultEnabled: boolean
  speedVar: string
  returnSpeedVar: string
  speedMax: number
  coolVar: string
  coolSecondaryVar: string
  heatVar: string
  damperVar: string
  freshDamperVar: string
  returnDamperVar: string
  exhaustDamperVar: string
  coolZoneX: number
  heatZoneX: number
  intakeColor: string
  coolColor: string
  heatColor: string
  neutralColor: string
  streamlines: readonly AirflowStreamlineSpec[]
  particleCount: number
  particleSize: number
  swirlZone: AirflowSwirlSpec | null
  swirlZones: readonly AirflowSwirlSpec[]
  chevrons: readonly AirflowChevronSegmentSpec[]
}

/** 热力能量幕布配置。 */
export interface ThermalCurtainSpec {
  position: Vec3
  size: readonly [number, number]
  rotationY: number
}

/** 热力区域粒子配置。 */
export interface ThermalParticlesSpec {
  count: number
  boundsMin: Vec3
  boundsMax: Vec3
  size: number
  speed: number
  driftX: number
}

/** 热力联动自发光材质目标配置。 */
export interface ThermalEmissiveTargetSpec {
  materialName: string
  baseColor: string
  baseIntensity: number
  pulseAmp: number
  pulseFreq: number
}

/** 单个热力腔体配置。 */
export interface ThermalChamberSpec {
  key: string
  intensityVar: string
  secondaryIntensityVar: string
  maxValue: number
  minThreshold: number
  color: string
  secondaryColor: string
  flowDir: -1 | 1
  lightPos: Vec3
  lightDistance: number
  lightIntensity: number
  curtains: readonly ThermalCurtainSpec[]
  particles: ThermalParticlesSpec | null
  emissiveMaterials: readonly ThermalEmissiveTargetSpec[]
}

/** 热力管道流光配置。 */
export interface ThermalPipeSpec {
  key: string
  intensityVar: string
  maxValue: number
  color: string
  radius: number
  speed: number
  paths: readonly (readonly Vec3[])[]
}

/** 喷雾加湿效果配置。 */
export interface ThermalMistSpec {
  intensityVar: string
  maxValue: number
  color: string
  nozzleX: number
  yMin: number
  yMax: number
  zMin: number
  zMax: number
  rows: number
  cols: number
  coneHeight: number
  coneRadius: number
  dropletCount: number
  dropletBoundsMin: Vec3
  dropletBoundsMax: Vec3
  dropletSize: number
}

/** 热力学与加湿图层完整配置。 */
export interface ThermalLayerSpec {
  key: string
  label: string
  kind: 'thermal'
  defaultEnabled: boolean
  chambers: readonly ThermalChamberSpec[]
  pipes: readonly ThermalPipeSpec[]
  mist: ThermalMistSpec | null
}

/** 旋转机械节点配置。 */
export interface MechanicsRotorSpec {
  nodeName: string
  axis: 'x' | 'y' | 'z'
  speedVar: string
  speedMax: number
  rpmAtMax: number
  direction: 1 | -1
}

/** 微振机械节点配置。 */
export interface MechanicsVibratorSpec {
  nodeName: string
  speedVar: string
  speedMax: number
  amplitude: number
}

/** 离心叶轮效果配置。 */
export interface MechanicsImpellerSpec {
  center: Vec3
  radius: number
  bladeCount: number
  speedVar: string
  speedMax: number
  color: string
  hubColor: string
}

/** 传动皮带脉冲配置。 */
export interface MechanicsBeltSpec {
  paths: readonly (readonly Vec3[])[]
  speedVar: string
  speedMax: number
  color: string
  radius: number
}

/** 雷达状态环配置。 */
export interface MechanicsRadarCollarSpec {
  center: Vec3
  radius: number
  speedVar: string
  faultVar: string
  bladeMaterialName: string
  normalColor: string
  standbyColor: string
  faultColor: string
}

/** 三色状态信标塔配置。 */
export interface MechanicsBeaconSpec {
  position: Vec3
  height: number
  radius: number
  speedVar: string
  secondarySpeedVar: string
  faultVar: string
  runColor: string
  standbyColor: string
  faultColor: string
}

/** 机箱边缘流水灯配置。 */
export interface MechanicsEdgeLedSpec {
  paths: readonly (readonly Vec3[])[]
  speedVar: string
  secondarySpeedVar: string
  coolVar: string
  heatVar: string
  steamVar: string
  mistVar: string
  faultVar: string
  radius: number
}

/** 状态指示光晕配置。 */
export interface MechanicsIndicatorHaloSpec {
  position: Vec3
  materialName: string
  activeVar: string
  minThreshold: number
  color: string
  size: number
}

/** 机械与信标图层完整配置。 */
export interface MechanicsLayerSpec {
  key: string
  label: string
  kind: 'mechanics'
  defaultEnabled: boolean
  rotors: readonly MechanicsRotorSpec[]
  vibrators: readonly MechanicsVibratorSpec[]
  impellers: readonly MechanicsImpellerSpec[]
  belts: readonly MechanicsBeltSpec[]
  radarCollars: readonly MechanicsRadarCollarSpec[]
  beaconTower: MechanicsBeaconSpec | null
  edgeLeds: MechanicsEdgeLedSpec | null
  indicatorHalos: readonly MechanicsIndicatorHaloSpec[]
}

/** 全息展示底座图层完整配置。 */
export interface HoloFloorLayerSpec {
  key: string
  label: string
  kind: 'holoFloor'
  defaultEnabled: boolean
  y: number
  center: readonly [number, number]
  width: number
  depth: number
  gridSize: number
  coolVar: string
  coolSecondaryVar: string
  heatVar: string
  steamVar: string
  mistVar: string
  speedVar: string
  secondarySpeedVar: string
}

/** 内置特效图层配置联合类型。 */
export type EffectLayerSpec =
  AirflowLayerSpec | ThermalLayerSpec | MechanicsLayerSpec | HoloFloorLayerSpec

/** 解析后的完整模型特效包定义。 */
export interface ModelEffectPackage {
  schemaVersion: 1 | 2
  name: string
  description: string
  coordTransform: EffectCoordTransform
  variables: readonly EffectVariableSpec[]
  themes: readonly EffectThemeSpec[]
  xray: EffectXraySpec | null
  layers: readonly EffectLayerSpec[]
  plugins: readonly EffectPluginInstanceSpec[]
  cameraPresets: readonly EffectCameraPresetSpec[]
  scenarios: readonly EffectScenarioSpec[]
}

/** 通用键值记录对象类型。 */
type Rec = Record<string, unknown>

/**
 * 判断值是否为非数组普通对象。
 * @param v 待检测值
 */
function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * 提取并修剪字符串值，类型不匹配时返回默认值。
 * @param v 待提取值
 * @param fallback 默认字符串
 */
function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback
}

/**
 * 提取有限数值，不合法时返回默认值。
 * @param v 待提取值
 * @param fallback 默认数值
 */
function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/**
 * 提取可选有限数值。
 * @param v 待提取值
 */
function optNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * 提取布尔值，类型不匹配时返回默认值。
 * @param v 待提取值
 * @param fallback 默认布尔值
 */
function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

/**
 * 提取三维坐标元组，不合法时返回默认值。
 * @param v 待提取值
 * @param fallback 默认三维元组
 */
function vec3(v: unknown, fallback: Vec3): Vec3 {
  if (!Array.isArray(v) || v.length < 3) return fallback
  return [
    num(v[0], fallback[0]),
    num(v[1], fallback[1]),
    num(v[2], fallback[2]),
  ]
}

/**
 * 提取三维坐标元组列表。
 * @param v 待提取值
 */
function vec3List(v: unknown): Vec3[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((p) => Array.isArray(p) && p.length >= 3)
    .map((p) => vec3(p, [0, 0, 0]))
}

/**
 * 提取非空字符串列表。
 * @param v 待提取值
 */
function strList(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((item): item is string => typeof item === 'string')
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * 解析特效整体坐标变换配置。
 * @param raw 原始输入值
 */
function parseCoordTransform(raw: unknown): EffectCoordTransform {
  if (!isRec(raw)) return { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }
  const scale = num(raw.scale, 1)
  return {
    position: vec3(raw.position, [0, 0, 0]),
    rotation: vec3(raw.rotation, [0, 0, 0]),
    scale: scale > 0 ? scale : 1,
  }
}

/**
 * 解析单个变量定义。
 * @param raw 原始输入值
 */
function parseVariable(raw: unknown): EffectVariableSpec | null {
  if (!isRec(raw)) return null
  const key = str(raw.key)
  if (key === '') return null
  const rawKind = str(raw.kind, 'number')
  const kind = rawKind === 'boolean' || rawKind === 'enum' ? rawKind : 'number'
  const defRaw = raw.defaultValue
  const defaultValue =
    typeof defRaw === 'boolean' ? (defRaw ? 1 : 0) : num(defRaw, 0)
  return {
    key,
    label: str(raw.label, key),
    unit: str(raw.unit),
    kind,
    defaultValue,
    min: optNum(raw.min),
    max: optNum(raw.max),
    step: optNum(raw.step),
    description: str(raw.description),
  }
}

/**
 * 解析单个材质的覆盖属性对象。
 * @param entry 原始属性记录
 */
function parseSingleOverride(entry: Rec): EffectMaterialOverride {
  const item: EffectMaterialOverride = {}
  if (typeof entry.color === 'string') item.color = entry.color
  const metalness = optNum(entry.metalness)
  if (metalness !== null) item.metalness = metalness
  const roughness = optNum(entry.roughness)
  if (roughness !== null) item.roughness = roughness
  if (typeof entry.emissive === 'string') item.emissive = entry.emissive
  const emissiveIntensity = optNum(entry.emissiveIntensity)
  if (emissiveIntensity !== null) item.emissiveIntensity = emissiveIntensity
  return item
}

/**
 * 解析材质名称到覆盖属性的映射表。
 * @param raw 原始输入值
 */
function parseMaterialOverrides(
  raw: unknown,
): Record<string, EffectMaterialOverride> {
  if (!isRec(raw)) return {}
  const out: Record<string, EffectMaterialOverride> = {}
  for (const [name, entry] of Object.entries(raw)) {
    if (isRec(entry) && name.trim() !== '') {
      out[name] = parseSingleOverride(entry)
    }
  }
  return out
}

/**
 * 解析单个视觉主题定义。
 * @param raw 原始输入值
 */
function parseTheme(raw: unknown): EffectThemeSpec | null {
  if (!isRec(raw)) return null
  const key = str(raw.key)
  if (key === '') return null
  const fp = isRec(raw.floorPalette)
    ? {
        gridPrimary: str(raw.floorPalette.gridPrimary, '#00d2ff'),
        gridSecondary: str(raw.floorPalette.gridSecondary, '#122940'),
        ringColor: str(raw.floorPalette.ringColor, '#00e5ff'),
        frameColor: str(raw.floorPalette.frameColor, '#00c8ff'),
      }
    : null
  return {
    key,
    label: str(raw.label, key),
    swatch: str(raw.swatch, '#00d2ff'),
    brushedMetalMaterials: strList(raw.brushedMetalMaterials),
    materialOverrides: parseMaterialOverrides(raw.materialOverrides),
    floorPalette: fp,
  }
}

/**
 * 解析外壳透视配置。
 * @param raw 原始输入值
 */
function parseXray(raw: unknown): EffectXraySpec | null {
  if (!isRec(raw)) return null
  const shellNodeNames = strList(raw.shellNodeNames)
  if (shellNodeNames.length === 0) return null
  return {
    shellNodeNames,
    shellOpacity: Math.min(1, Math.max(0.02, num(raw.shellOpacity, 0.16))),
    wireframeColor: str(raw.wireframeColor, '#00f0ff'),
    wireframeOpacity: Math.min(
      1,
      Math.max(0.05, num(raw.wireframeOpacity, 0.42)),
    ),
    wireframeThresholdAngle: num(raw.wireframeThresholdAngle, 22),
  }
}

/**
 * 解析方向箭头所属支路类型。
 * @param raw 原始输入值
 */
function parseChevronBranch(raw: unknown): AirflowChevronSegmentSpec['branch'] {
  const b = str(raw, 'supply')
  if (b === 'return' || b === 'fresh' || b === 'exhaust') return b
  return 'supply'
}

/**
 * 解析气流方向箭头分段列表。
 * @param raw 原始输入值
 */
function parseAirflowChevrons(raw: unknown): AirflowChevronSegmentSpec[] {
  return (Array.isArray(raw) ? raw : [])
    .filter(isRec)
    .map((c) => {
      const m = str(c.colorMode, 'intake')
      const colorMode: AirflowChevronSegmentSpec['colorMode'] =
        m === 'cool' || m === 'heat' || m === 'outlet' ? m : 'intake'
      return {
        points: vec3List(c.points),
        count: Math.min(24, Math.max(1, Math.round(num(c.count, 3)))),
        size: Math.max(0.05, num(c.size, 0.42)),
        colorMode,
        branch: parseChevronBranch(c.branch),
      }
    })
    .filter((c) => c.points.length >= 2)
}

/**
 * 解析单个气流旋涡区域配置。
 * @param raw 原始输入值
 */
function parseSwirlZone(raw: unknown): AirflowSwirlSpec | null {
  if (!isRec(raw)) return null
  return {
    xMin: num(raw.xMin, 4.8),
    xMax: num(raw.xMax, 6.4),
    center: vec3(raw.center, [5.6, 1.35, -0.1]),
    radius: Math.max(0.1, num(raw.radius, 0.72)),
    strength: num(raw.strength, 1),
  }
}

/**
 * 解析气流旋涡区域列表，兼容单区域字段。
 * @param raw 气流图层原始记录
 */
function parseSwirlZones(raw: Rec): AirflowSwirlSpec[] {
  if (Array.isArray(raw.swirlZones)) {
    return raw.swirlZones
      .map(parseSwirlZone)
      .filter((s): s is AirflowSwirlSpec => s !== null)
  }
  const single = parseSwirlZone(raw.swirlZone)
  return single !== null ? [single] : []
}

/**
 * 解析气流流线定义列表。
 * @param raw 原始输入值
 */
function parseStreamlines(raw: unknown): AirflowStreamlineSpec[] {
  return (Array.isArray(raw) ? raw : [])
    .filter(isRec)
    .map((s) => {
      const b = str(s.branch, 'main')
      const branch: AirflowStreamlineSpec['branch'] =
        b === 'fresh' || b === 'exhaust' ? b : 'main'
      return {
        points: vec3List(s.points),
        radius: Math.max(0.004, num(s.radius, 0.032)),
        phase: num(s.phase, 0),
        speedMul: num(s.speedMul, 1),
        branch,
      }
    })
    .filter((s) => s.points.length >= 2)
}

/**
 * 解析气流图层配置。
 * @param raw 原始配置记录
 * @param key 图层键名
 */
function parseAirflowLayer(raw: Rec, key: string): AirflowLayerSpec {
  const swirlZones = parseSwirlZones(raw)
  return {
    key,
    label: str(raw.label, '3D 流体风道'),
    kind: 'airflow',
    defaultEnabled: bool(raw.defaultEnabled, true),
    speedVar: str(raw.speedVar, 'fanFrequency'),
    returnSpeedVar: str(raw.returnSpeedVar),
    speedMax: Math.max(1, num(raw.speedMax, 50)),
    coolVar: str(raw.coolVar, 'coolingValve'),
    coolSecondaryVar: str(raw.coolSecondaryVar),
    heatVar: str(raw.heatVar, 'heatingValve'),
    damperVar: str(raw.damperVar, 'damperOpening'),
    freshDamperVar: str(raw.freshDamperVar),
    returnDamperVar: str(raw.returnDamperVar),
    exhaustDamperVar: str(raw.exhaustDamperVar),
    coolZoneX: num(raw.coolZoneX, -1.58),
    heatZoneX: num(raw.heatZoneX, 0.02),
    intakeColor: str(raw.intakeColor, '#38bdf8'),
    coolColor: str(raw.coolColor, '#00e5ff'),
    heatColor: str(raw.heatColor, '#ff6b2b'),
    neutralColor: str(raw.neutralColor, '#7dd3fc'),
    streamlines: parseStreamlines(raw.streamlines),
    particleCount: Math.min(
      3000,
      Math.max(0, Math.round(num(raw.particleCount, 1200))),
    ),
    particleSize: Math.max(0.04, num(raw.particleSize, 0.22)),
    swirlZone: swirlZones[0] ?? null,
    swirlZones,
    chevrons: parseAirflowChevrons(raw.chevrons),
  }
}

/**
 * 解析热力腔体粒子配置。
 * @param raw 原始输入值
 */
function parseThermalParticles(raw: unknown): ThermalParticlesSpec | null {
  if (!isRec(raw)) return null
  return {
    count: Math.min(800, Math.max(10, Math.round(num(raw.count, 160)))),
    boundsMin: vec3(raw.boundsMin, [-1, 0.2, -0.8]),
    boundsMax: vec3(raw.boundsMax, [1, 2.8, 0.8]),
    size: Math.max(0.02, num(raw.size, 0.14)),
    speed: Math.max(0.05, num(raw.speed, 0.7)),
    driftX: num(raw.driftX, 0),
  }
}

/**
 * 解析单个热力腔体配置。
 * @param raw 原始腔体记录
 */
function parseThermalChamber(raw: Rec): ThermalChamberSpec | null {
  const key = str(raw.key)
  if (key === '') return null
  const curtains = (Array.isArray(raw.curtains) ? raw.curtains : [])
    .filter(isRec)
    .map((c) => {
      const sz = Array.isArray(c.size) ? c.size : [1.2, 2.2]
      return {
        position: vec3(c.position, [0, 1.2, 0]),
        size: [num(sz[0], 1.2), num(sz[1], 2.2)] as const,
        rotationY: num(c.rotationY, 0),
      }
    })
  const emissiveMaterials = (
    Array.isArray(raw.emissiveMaterials) ? raw.emissiveMaterials : []
  )
    .filter(isRec)
    .map((m) => ({
      materialName: str(m.materialName),
      baseColor: str(m.baseColor, '#00aaff'),
      baseIntensity: num(m.baseIntensity, 1.2),
      pulseAmp: num(m.pulseAmp, 0.45),
      pulseFreq: num(m.pulseFreq, 3.0),
    }))
    .filter((m) => m.materialName !== '')
  return {
    key,
    intensityVar: str(raw.intensityVar, 'coolingValve'),
    secondaryIntensityVar: str(raw.secondaryIntensityVar),
    maxValue: Math.max(1, num(raw.maxValue, 100)),
    minThreshold: num(raw.minThreshold, 1),
    color: str(raw.color, '#00d8ff'),
    secondaryColor: str(raw.secondaryColor, '#0088ff'),
    flowDir: num(raw.flowDir, -1) >= 0 ? 1 : -1,
    lightPos: vec3(raw.lightPos, [0, 1.5, 0]),
    lightDistance: Math.max(0.5, num(raw.lightDistance, 5.5)),
    lightIntensity: Math.max(0, num(raw.lightIntensity, 4.5)),
    curtains,
    particles: parseThermalParticles(raw.particles),
    emissiveMaterials,
  }
}

/**
 * 解析热力管道流光配置列表。
 * @param raw 原始输入值
 */
function parseThermalPipes(raw: unknown): ThermalPipeSpec[] {
  return (Array.isArray(raw) ? raw : [])
    .filter(isRec)
    .map((p) => ({
      key: str(p.key, 'pipe'),
      intensityVar: str(p.intensityVar),
      maxValue: Math.max(1, num(p.maxValue, 100)),
      color: str(p.color, '#00e5ff'),
      radius: Math.max(0.005, num(p.radius, 0.04)),
      speed: num(p.speed, 1.4),
      paths: (Array.isArray(p.paths) ? p.paths : [])
        .map(vec3List)
        .filter((pts) => pts.length >= 2),
    }))
    .filter((p) => p.paths.length > 0)
}

/**
 * 解析喷雾加湿效果配置。
 * @param raw 原始输入值
 */
function parseThermalMist(raw: unknown): ThermalMistSpec | null {
  if (!isRec(raw)) return null
  return {
    intensityVar: str(raw.intensityVar, 'humidifierValve'),
    maxValue: Math.max(1, num(raw.maxValue, 100)),
    color: str(raw.color, '#7cf7e4'),
    nozzleX: num(raw.nozzleX, 2.2),
    yMin: num(raw.yMin, 0.55),
    yMax: num(raw.yMax, 2.35),
    zMin: num(raw.zMin, -0.55),
    zMax: num(raw.zMax, 0.55),
    rows: Math.min(8, Math.max(1, Math.round(num(raw.rows, 5)))),
    cols: Math.min(6, Math.max(1, Math.round(num(raw.cols, 3)))),
    coneHeight: Math.max(0.1, num(raw.coneHeight, 1.25)),
    coneRadius: Math.max(0.05, num(raw.coneRadius, 0.24)),
    dropletCount: Math.min(
      800,
      Math.max(0, Math.round(num(raw.dropletCount, 260))),
    ),
    dropletBoundsMin: vec3(raw.dropletBoundsMin, [1.8, 0.3, -0.75]),
    dropletBoundsMax: vec3(raw.dropletBoundsMax, [3.6, 2.6, 0.75]),
    dropletSize: Math.max(0.04, num(raw.dropletSize, 0.24)),
  }
}

/**
 * 解析热力学与加湿图层配置。
 * @param raw 原始配置记录
 * @param key 图层键名
 */
function parseThermalLayer(raw: Rec, key: string): ThermalLayerSpec {
  const chambers = (Array.isArray(raw.chambers) ? raw.chambers : [])
    .filter(isRec)
    .map(parseThermalChamber)
    .filter((c): c is ThermalChamberSpec => c !== null)
  return {
    key,
    label: str(raw.label, '热力学与加湿'),
    kind: 'thermal',
    defaultEnabled: bool(raw.defaultEnabled, true),
    chambers,
    pipes: parseThermalPipes(raw.pipes),
    mist: parseThermalMist(raw.mist),
  }
}

/**
 * 解析旋转机械节点配置列表。
 * @param raw 原始输入值
 */
function parseMechanicsRotors(raw: unknown): MechanicsRotorSpec[] {
  return (Array.isArray(raw) ? raw : [])
    .filter(isRec)
    .map((r) => {
      const ax = str(r.axis, 'z')
      const axis: 'x' | 'y' | 'z' = ax === 'x' || ax === 'y' ? ax : 'z'
      const direction: 1 | -1 = num(r.direction, -1) >= 0 ? 1 : -1
      return {
        nodeName: str(r.nodeName),
        axis,
        speedVar: str(r.speedVar, 'fanFrequency'),
        speedMax: Math.max(1, num(r.speedMax, 50)),
        rpmAtMax: num(r.rpmAtMax, 180),
        direction,
      }
    })
    .filter((r) => r.nodeName !== '')
}

/**
 * 解析雷达状态环配置列表。
 * @param raw 原始输入值
 */
function parseMechanicsRadarCollars(raw: unknown): MechanicsRadarCollarSpec[] {
  return (Array.isArray(raw) ? raw : []).filter(isRec).map((c) => ({
    center: vec3(c.center, [5.6, 0.73, 0.6]),
    radius: Math.max(0.05, num(c.radius, 0.32)),
    speedVar: str(c.speedVar, 'fanFrequency'),
    faultVar: str(c.faultVar, 'faultState'),
    bladeMaterialName: str(c.bladeMaterialName),
    normalColor: str(c.normalColor, '#00ffaa'),
    standbyColor: str(c.standbyColor, '#f59e0b'),
    faultColor: str(c.faultColor, '#ff3b4e'),
  }))
}

/**
 * 解析机械图层中的振动、叶轮、皮带与雷达环部件配置。
 * @param raw 原始机械图层记录
 */
function parseMechanicsParts(
  raw: Rec,
): Pick<
  MechanicsLayerSpec,
  'vibrators' | 'impellers' | 'belts' | 'radarCollars'
> {
  const vibrators = (Array.isArray(raw.vibrators) ? raw.vibrators : [])
    .filter(isRec)
    .map((v) => ({
      nodeName: str(v.nodeName),
      speedVar: str(v.speedVar, 'fanFrequency'),
      speedMax: Math.max(1, num(v.speedMax, 50)),
      amplitude: Math.min(0.05, Math.max(0, num(v.amplitude, 0.004))),
    }))
    .filter((v) => v.nodeName !== '')
  const impellers = (Array.isArray(raw.impellers) ? raw.impellers : [])
    .filter(isRec)
    .map((i) => ({
      center: vec3(i.center, [5.6, 1.35, -0.1]),
      radius: Math.max(0.05, num(i.radius, 0.56)),
      bladeCount: Math.min(20, Math.max(3, Math.round(num(i.bladeCount, 10)))),
      speedVar: str(i.speedVar, 'fanFrequency'),
      speedMax: Math.max(1, num(i.speedMax, 50)),
      color: str(i.color, '#00e5ff'),
      hubColor: str(i.hubColor, '#1e3a5f'),
    }))
  const belts = (Array.isArray(raw.belts) ? raw.belts : [])
    .filter(isRec)
    .map((b) => ({
      paths: (Array.isArray(b.paths) ? b.paths : [])
        .map(vec3List)
        .filter((pts) => pts.length >= 2),
      speedVar: str(b.speedVar, 'fanFrequency'),
      speedMax: Math.max(1, num(b.speedMax, 50)),
      color: str(b.color, '#00ffaa'),
      radius: Math.max(0.005, num(b.radius, 0.025)),
    }))
    .filter((b) => b.paths.length > 0)
  return {
    vibrators,
    impellers,
    belts,
    radarCollars: parseMechanicsRadarCollars(raw.radarCollars),
  }
}

/**
 * 解析机械图层中的信标塔、边灯与指示光晕配置。
 * @param raw 原始机械图层记录
 */
function parseMechanicsSignals(
  raw: Rec,
): Pick<MechanicsLayerSpec, 'beaconTower' | 'edgeLeds' | 'indicatorHalos'> {
  const beaconTower = isRec(raw.beaconTower)
    ? {
        position: vec3(raw.beaconTower.position, [5.6, 3.2, 0]),
        height: Math.max(0.1, num(raw.beaconTower.height, 0.65)),
        radius: Math.max(0.03, num(raw.beaconTower.radius, 0.11)),
        speedVar: str(raw.beaconTower.speedVar, 'fanFrequency'),
        secondarySpeedVar: str(raw.beaconTower.secondarySpeedVar),
        faultVar: str(raw.beaconTower.faultVar, 'faultState'),
        runColor: str(raw.beaconTower.runColor, '#00ff9d'),
        standbyColor: str(raw.beaconTower.standbyColor, '#fbbf24'),
        faultColor: str(raw.beaconTower.faultColor, '#ff3352'),
      }
    : null
  const edgeLedsRaw = isRec(raw.edgeLeds)
    ? {
        paths: (Array.isArray(raw.edgeLeds.paths) ? raw.edgeLeds.paths : [])
          .map(vec3List)
          .filter((pts) => pts.length >= 2),
        speedVar: str(raw.edgeLeds.speedVar, 'fanFrequency'),
        secondarySpeedVar: str(raw.edgeLeds.secondarySpeedVar),
        coolVar: str(raw.edgeLeds.coolVar, 'coolingValve'),
        heatVar: str(raw.edgeLeds.heatVar, 'heatingValve'),
        steamVar: str(raw.edgeLeds.steamVar),
        mistVar: str(raw.edgeLeds.mistVar),
        faultVar: str(raw.edgeLeds.faultVar, 'faultState'),
        radius: Math.max(0.005, num(raw.edgeLeds.radius, 0.022)),
      }
    : null
  const indicatorHalos = (
    Array.isArray(raw.indicatorHalos) ? raw.indicatorHalos : []
  )
    .filter(isRec)
    .map((h) => ({
      position: vec3(h.position, [0, 1, 0]),
      materialName: str(h.materialName),
      activeVar: str(h.activeVar),
      minThreshold: num(h.minThreshold, 1),
      color: str(h.color, '#00e5ff'),
      size: Math.max(0.05, num(h.size, 0.32)),
    }))
  return {
    beaconTower,
    edgeLeds:
      edgeLedsRaw !== null && edgeLedsRaw.paths.length > 0 ? edgeLedsRaw : null,
    indicatorHalos,
  }
}

/**
 * 解析机械与信标图层配置。
 * @param raw 原始配置记录
 * @param key 图层键名
 */
function parseMechanicsLayer(raw: Rec, key: string): MechanicsLayerSpec {
  return {
    key,
    label: str(raw.label, '机械传动与信标'),
    kind: 'mechanics',
    defaultEnabled: bool(raw.defaultEnabled, true),
    rotors: parseMechanicsRotors(raw.rotors),
    ...parseMechanicsParts(raw),
    ...parseMechanicsSignals(raw),
  }
}

/**
 * 解析全息展示底座图层配置。
 * @param raw 原始配置记录
 * @param key 图层键名
 */
function parseHoloFloorLayer(raw: Rec, key: string): HoloFloorLayerSpec {
  const c = Array.isArray(raw.center) ? raw.center : [0, 0]
  return {
    key,
    label: str(raw.label, '全息展示底座'),
    kind: 'holoFloor',
    defaultEnabled: bool(raw.defaultEnabled, true),
    y: num(raw.y, -0.02),
    center: [num(c[0], 0), num(c[1], 0)] as const,
    width: Math.max(1, num(raw.width, 18.0)),
    depth: Math.max(1, num(raw.depth, 4.4)),
    gridSize: Math.max(2, num(raw.gridSize, 32)),
    coolVar: str(raw.coolVar, 'coolingValve'),
    coolSecondaryVar: str(raw.coolSecondaryVar),
    heatVar: str(raw.heatVar, 'heatingValve'),
    steamVar: str(raw.steamVar),
    mistVar: str(raw.mistVar),
    speedVar: str(raw.speedVar, 'fanFrequency'),
    secondarySpeedVar: str(raw.secondarySpeedVar),
  }
}

/**
 * 解析单条工况匹配条件。
 * @param raw 原始输入值
 */
function parseScenarioCondition(raw: unknown): EffectScenarioCondition | null {
  if (!isRec(raw)) return null
  const v = str(raw.var)
  if (v === '') return null
  const rawOp = str(raw.op, 'gte')
  const op: EffectScenarioOperator =
    rawOp === 'gt' || rawOp === 'lt' || rawOp === 'lte' ? rawOp : 'gte'
  return { var: v, op, value: num(raw.value, 0) }
}

/**
 * 解析键值布尔映射对象。
 * @param raw 原始输入值
 */
function parseBoolMap(raw: unknown): Record<string, boolean> {
  if (!isRec(raw)) return {}
  const out: Record<string, boolean> = {}
  for (const [k, val] of Object.entries(raw)) {
    if (k.trim() !== '' && typeof val === 'boolean') out[k.trim()] = val
  }
  return out
}

/**
 * 解析单个运行工况规则定义。
 * @param raw 原始输入值
 */
function parseScenario(raw: unknown): EffectScenarioSpec | null {
  if (!isRec(raw)) return null
  const key = str(raw.key)
  if (key === '') return null
  const all = (Array.isArray(raw.all) ? raw.all : [])
    .map(parseScenarioCondition)
    .filter((c): c is EffectScenarioCondition => c !== null)
  const any = (Array.isArray(raw.any) ? raw.any : [])
    .map(parseScenarioCondition)
    .filter((c): c is EffectScenarioCondition => c !== null)
  const hasPresetValues =
    isRec(raw.presetValues) &&
    Object.values(raw.presetValues).some(
      (v) => typeof v === 'number' && Number.isFinite(v),
    )
  const isManualPreset =
    raw.autoMatch === false ||
    (all.length === 0 && any.length === 0 && hasPresetValues)
  return {
    key,
    label: str(raw.label, key),
    color: str(raw.color, '#00e5ff'),
    description: str(raw.description),
    all,
    any,
    layerOverrides: parseBoolMap(raw.layerOverrides),
    ...(isManualPreset ? { autoMatch: false } : {}),
  }
}

/**
 * 按类型分派并解析单个内置特效图层配置。
 * @param raw 原始输入值
 */
function parseLayer(raw: unknown): EffectLayerSpec | null {
  if (!isRec(raw)) return null
  const key = str(raw.key)
  const kind = str(raw.kind)
  if (key === '') return null
  if (kind === 'airflow') return parseAirflowLayer(raw, key)
  if (kind === 'thermal') return parseThermalLayer(raw, key)
  if (kind === 'mechanics') return parseMechanicsLayer(raw, key)
  if (kind === 'holoFloor') return parseHoloFloorLayer(raw, key)
  return null
}

/**
 * 解析单个相机预设配置。
 * @param raw 原始输入值
 */
function parseCameraPreset(raw: unknown): EffectCameraPresetSpec | null {
  if (!isRec(raw)) return null
  const key = str(raw.key)
  if (key === '') return null
  return {
    key,
    label: str(raw.label, key),
    position: vec3(raw.position, [0, 4, 10]),
    target: vec3(raw.target, [0, 2, 0]),
    fov: Math.min(135, Math.max(10, num(raw.fov, 42))),
  }
}

/**
 * 解析插件包内文件校验记录。
 * @param raw 原始输入值
 */
function parsePluginFileStamp(
  raw: unknown,
): ModelEffectV2PluginFileStamp | null {
  if (!isRec(raw)) return null
  const path = str(raw.path)
  if (path === '') return null
  const contentType = str(raw.contentType)
  const out: ModelEffectV2PluginFileStamp = { path, sha256: str(raw.sha256) }
  if (contentType !== '') out.contentType = contentType
  return out
}

/**
 * 解析插件运行时类型。
 * @param raw 原始输入值
 */
function parsePluginRuntime(raw: unknown): EffectPluginRuntime {
  if (raw === 'shader' || raw === 'esm') return raw
  return 'declarative'
}

/**
 * 解析插件来源类型。
 * @param raw 原始输入值
 */
function parsePluginSource(raw: unknown): EffectPluginSource {
  return raw === 'uploaded' ? 'uploaded' : 'builtin'
}

/**
 * 解析单个插件实例配置规范。
 * @param raw 原始输入值
 */
function parsePluginInstance(raw: unknown): EffectPluginInstanceSpec | null {
  if (!isRec(raw)) return null
  const key = str(raw.key)
  const pluginSlug = str(raw.pluginSlug)
  const pluginVersion = str(raw.pluginVersion, '1.0.0')
  if (key === '' || pluginSlug === '') return null
  const files = (Array.isArray(raw.files) ? raw.files : [])
    .map(parsePluginFileStamp)
    .filter((item): item is ModelEffectV2PluginFileStamp => item !== null)
  const baseUrl = str(raw.baseUrl)
  const spec: EffectPluginInstanceSpec = {
    key,
    label: str(raw.label, pluginSlug),
    pluginId: str(raw.pluginId),
    pluginSlug,
    pluginVersion,
    runtime: parsePluginRuntime(raw.runtime),
    entryFile: str(raw.entryFile),
    checksum: str(raw.checksum),
    source: parsePluginSource(raw.source),
    defaultEnabled: bool(raw.defaultEnabled, true),
    config: isRec(raw.config) ? raw.config : {},
    files,
    ...(baseUrl !== '' ? { baseUrl } : {}),
  }
  return spec
}

/**
 * 解析指定内置图层类型的配置。
 * @param kind 图层类型
 * @param key 图层键名
 * @param raw 原始配置对象
 */
export function parseBuiltinLayerSpec(
  kind: 'airflow' | 'thermal' | 'mechanics' | 'holoFloor',
  key: string,
  raw: Record<string, unknown>,
): EffectLayerSpec {
  if (kind === 'airflow') return parseAirflowLayer(raw, key)
  if (kind === 'thermal') return parseThermalLayer(raw, key)
  if (kind === 'mechanics') return parseMechanicsLayer(raw, key)
  return parseHoloFloorLayer(raw, key)
}

/**
 * 解析外壳透视配置。
 * @param raw 原始配置对象
 */
export function parseEffectXraySpec(raw: unknown): EffectXraySpec | null {
  return parseXray(raw)
}

/**
 * 解析完整模型特效包定义，结构不合法时抛出错误。
 * @param raw 原始特效包数据
 */
export function parseModelEffectPackage(raw: unknown): ModelEffectPackage {
  if (!isRec(raw)) throw new Error('特效文件必须是 JSON 对象')
  const ver = raw.schemaVersion
  if (ver !== 1 && ver !== 2)
    throw new Error('不支持的特效包版本号（仅支持 v1/v2）')
  const variables = (Array.isArray(raw.variables) ? raw.variables : [])
    .map(parseVariable)
    .filter((v): v is EffectVariableSpec => v !== null)
  const themes = (Array.isArray(raw.themes) ? raw.themes : [])
    .map(parseTheme)
    .filter((t): t is EffectThemeSpec => t !== null)
  const layers = (Array.isArray(raw.layers) ? raw.layers : [])
    .map(parseLayer)
    .filter((l): l is EffectLayerSpec => l !== null)
  const plugins = (Array.isArray(raw.plugins) ? raw.plugins : [])
    .map(parsePluginInstance)
    .filter((p): p is EffectPluginInstanceSpec => p !== null)
  const cameraPresets = (
    Array.isArray(raw.cameraPresets) ? raw.cameraPresets : []
  )
    .map(parseCameraPreset)
    .filter((p): p is EffectCameraPresetSpec => p !== null)
  const scenarios = (Array.isArray(raw.scenarios) ? raw.scenarios : [])
    .map(parseScenario)
    .filter((s): s is EffectScenarioSpec => s !== null)
  return {
    schemaVersion: ver,
    name: str(raw.name, '未命名特效'),
    description: str(raw.description),
    coordTransform: parseCoordTransform(raw.coordTransform),
    variables,
    themes,
    xray: parseXray(raw.xray),
    layers,
    plugins,
    cameraPresets,
    scenarios,
  }
}
