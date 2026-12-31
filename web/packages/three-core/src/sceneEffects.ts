/** @fileoverview 场景特效层管理，包含星空、底座舞台与包裹光柱三类独立可叠加装饰效果。 */
import type {
  TwinLightColumn,
  TwinPedestal,
  TwinSceneEffects,
  TwinStarfield,
  Vec3,
} from '@dt/twin-config'
import * as THREE from 'three'
import { Reflector } from 'three/addons/objects/Reflector.js'

import { createPedestalGrid, createPedestalRing } from './pedestalSurface'
import { disposeSceneGraph } from './sceneCore'
import { resolveColorSpec } from './themeColor'

const COLOR_FALLBACK = '#00cefc' // 颜色规格解析失败时的兜底色
const STAR_COLOR = '#dfe9ff' // 星空星点颜色
const NEBULA_COLOR = '#3a5cff' // 星云辉光颜色

const BASE_STAR_COUNT = 900 // 密度为 1 时的基础星点数
const MAX_STAR_COUNT = 4000 // 星点数上限
const STAR_SHELL_RATIO = 6 // 星壳半径相对模型对角线倍数
const NEBULA_SHELL_RATIO = 5.4 // 星云球半径相对模型对角线倍数
const STAR_SHELL_INNER = 0.75 // 星点在星壳内的最小相对半径
const STAR_SPIN_RATE = 0.02 // 速度为 1 时的星空自转角速度
const STAR_SIZE = 1.6 // 星点像素尺寸
const STAR_OPACITY = 0.9 // 星点不透明度
const NEBULA_OPACITY = 0.22 // 星云辉光不透明度
const NEBULA_SEGMENTS_H = 24 // 星云球水平分段数
const NEBULA_SEGMENTS_V = 16 // 星云球垂直分段数
const NEBULA_RENDER_ORDER = -20 // 星云渲染顺序
const STAR_RENDER_ORDER = -10 // 星点渲染顺序

const FOOTPRINT_RATIO = 0.5 // 模型占地半径相对对角线估算比例
const MODEL_HEIGHT_RATIO = 0.5 // 模型高度相对对角线估算比例
const MIN_STAGE_RADIUS = 0.2 // 底座舞台最小半径
const MAX_STAGE_FOOTPRINT_RADIUS = 400 // 底座基础占地半径上限
const COPLANAR_STEP = 0.002 // 底座各子层相对半径的抬升步长
const GROUND_SEGMENTS = 48 // 底座圆面分段数
const GROUND_OPACITY = 0.35 // 渐变地不透明度
const SHADOW_OPACITY = 0.45 // 接触阴影不透明度
const SHADOW_RADIUS_RATIO = 0.55 // 接触阴影相对底座半径比例
const SOFT_REFLECTION_SIZE = 256 // 柔和反射纹理尺寸
const MIRROR_REFLECTION_SIZE = 512 // 镜面反射纹理尺寸
const SOFT_REFLECTION_OPACITY = 0.3 // 柔和反射不透明度
const MIRROR_REFLECTION_OPACITY = 0.68 // 镜面反射不透明度
const SOFT_REFLECTION_BLUR = 2.4 // 柔和反射模糊半径
const MIRROR_REFLECTION_BLUR = 0 // 镜面反射模糊半径
const REFLECTION_CLIP_BIAS = 0.003 // 反射剪裁偏移

const MIN_COLUMN_HEIGHT = 0.2 // 光柱最小高度
const MAX_COLUMN_HEIGHT = 800 // 光柱最大高度
const BEAM_RADIUS_RATIO = 0.09 // 细光柱半径相对底座占地比例
const DOME_RADIUS_RATIO = 1.05 // 能量罩半径相对底座占地比例
const BEAM_SEGMENTS = 24 // 光柱圆周分段数
const DOME_SEGMENTS_H = 32 // 能量罩水平分段数
const DOME_SEGMENTS_V = 16 // 能量罩垂直分段数
const COLUMN_BASE_OPACITY = 0.5 // 光柱基准不透明度
const SCAN_RATE = 0.35 // 扫描带基础移动速率

/** 辉光类特效的着色器参数集合。 */
type GlowUniforms = {
  uColor: { value: THREE.Color }
  uOpacity: { value: number }
}

/** 扫描光柱类特效的着色器参数集合。 */
type ScanUniforms = {
  uColor: { value: THREE.Color }
  uOpacity: { value: number }
  uProgress: { value: number }
}

// 通用顶点着色器
const VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

// 径向渐变片元着色器
const RADIAL_FRAGMENT = `
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vUv;
void main() {
  float edge = clamp(distance(vUv, vec2(0.5)) * 2.0, 0.0, 1.0);
  gl_FragColor = vec4(uColor, (1.0 - smoothstep(0.0, 1.0, edge)) * uOpacity);
}
`

// 星云辉光片元着色器
const NEBULA_FRAGMENT = `
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vUv;
void main() {
  float band = 1.0 - clamp(abs(vUv.y - 0.5) * 2.0, 0.0, 1.0);
  gl_FragColor = vec4(uColor, pow(band, 3.0) * uOpacity);
}
`

// 光柱扫描片元着色器
const COLUMN_FRAGMENT = `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uProgress;
varying vec2 vUv;
void main() {
  float fade = 1.0 - vUv.y;
  float offset = abs(vUv.y - uProgress);
  float scan = 1.0 - smoothstep(0.002, 0.011 + fwidth(vUv.y), offset);
  float halo = 1.0 - smoothstep(0.0, 0.067, offset);
  float alpha = uOpacity * (fade * fade * 0.24 + scan * 0.64 + halo * 0.23);
  gl_FragColor = vec4(uColor, clamp(alpha, 0.0, 1.0));
  #include <colorspace_fragment>
}
`

// 底座反射顶点着色器
const REFLECTION_VERTEX = `
uniform mat4 textureMatrix;
varying vec4 vReflectionUv;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
  vReflectionUv = textureMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}
`

// 底座反射片元着色器
const REFLECTION_FRAGMENT = `
uniform vec3 color;
uniform sampler2D tDiffuse;
uniform float uOpacity;
uniform float uBlur;
uniform vec2 uTexelSize;
varying vec4 vReflectionUv;
#include <logdepthbuf_pars_fragment>

float blendOverlay(float base, float blend) {
  return base < 0.5
    ? 2.0 * base * blend
    : 1.0 - 2.0 * (1.0 - base) * (1.0 - blend);
}

vec3 blendOverlay(vec3 base, vec3 blend) {
  return vec3(
    blendOverlay(base.r, blend.r),
    blendOverlay(base.g, blend.g),
    blendOverlay(base.b, blend.b)
  );
}

void main() {
  #include <logdepthbuf_fragment>
  vec2 projectedUv = vReflectionUv.xy / max(vReflectionUv.w, 0.00001);
  vec2 offset = uTexelSize * uBlur;
  vec4 reflected = texture2D(tDiffuse, projectedUv) * 0.4;
  reflected += texture2D(tDiffuse, projectedUv + vec2(offset.x, 0.0)) * 0.15;
  reflected += texture2D(tDiffuse, projectedUv - vec2(offset.x, 0.0)) * 0.15;
  reflected += texture2D(tDiffuse, projectedUv + vec2(0.0, offset.y)) * 0.15;
  reflected += texture2D(tDiffuse, projectedUv - vec2(0.0, offset.y)) * 0.15;
  gl_FragColor = vec4(blendOverlay(reflected.rgb, color), uOpacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

/** 创建特效着色器材质的配置项。 */
interface EffectMaterialOptions {
  fragment: string
  uniforms: GlowUniforms | ScanUniforms
  side: THREE.Side
  /** 是否使用加色混合模式。 */
  additive: boolean
}

/**
 * 创建特效使用的透明着色器材质。
 * @param options 着色器源码、参数与混合选项
 */
function createEffectMaterial(
  options: EffectMaterialOptions,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: options.uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader: options.fragment,
    transparent: true,
    depthWrite: false,
    side: options.side,
    blending: options.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  })
}

/**
 * 构建辉光材质使用的着色器参数对象。
 * @param color 辉光颜色
 * @param opacity 不透明度
 */
function glowUniforms(color: THREE.Color, opacity: number): GlowUniforms {
  return { uColor: { value: color }, uOpacity: { value: opacity } }
}

/** 单个场景特效实例的统一接口。 */
interface Effect {
  readonly group: THREE.Group
  setWorldScale(diagonal: number): void
  update(step: number): void
  /** 释放特效自管理的额外图形资源。 */
  dispose?(): void
}

/** 创建固定种子的伪随机数生成器。 */
function createRandom(): () => number {
  let seed = 0x9e3779b9
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 0x100000000
  }
}

/**
 * 在单位球壳范围内生成一颗星点的位置坐标。
 * @param target 写入目标数组
 * @param offset 起始偏移下标
 * @param random 随机数生成函数
 */
function fillStar(
  target: Float32Array,
  offset: number,
  random: () => number,
): void {
  const theta = random() * Math.PI * 2
  const cosPhi = random() * 2 - 1
  const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi))
  const radius = STAR_SHELL_INNER + (1 - STAR_SHELL_INNER) * random()
  target[offset] = radius * sinPhi * Math.cos(theta)
  target[offset + 1] = radius * cosPhi
  target[offset + 2] = radius * sinPhi * Math.sin(theta)
}

/**
 * 按指定密度创建星点云对象；数量为零时返回空。
 * @param density 星点密度系数
 */
function createStars(density: number): THREE.Points | null {
  const count = Math.min(
    MAX_STAR_COUNT,
    Math.round(BASE_STAR_COUNT * Math.max(0, density)),
  )
  if (count <= 0) return null
  const random = createRandom()
  const positions = new Float32Array(count * 3)
  for (let index = 0; index < count; index += 1) {
    fillStar(positions, index * 3, random)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const material = new THREE.PointsMaterial({
    color: new THREE.Color(STAR_COLOR),
    size: STAR_SIZE,
    sizeAttenuation: false,
    transparent: true,
    opacity: STAR_OPACITY,
    depthWrite: false,
  })
  const points = new THREE.Points(geometry, material)
  points.name = 'twin-starfield-points'
  points.renderOrder = STAR_RENDER_ORDER
  return points
}

/** 创建星云辉光背景球面。 */
function createNebula(): THREE.Mesh {
  const geometry = new THREE.SphereGeometry(
    1,
    NEBULA_SEGMENTS_H,
    NEBULA_SEGMENTS_V,
  )
  const mesh = new THREE.Mesh(
    geometry,
    createEffectMaterial({
      fragment: NEBULA_FRAGMENT,
      uniforms: glowUniforms(new THREE.Color(NEBULA_COLOR), NEBULA_OPACITY),
      side: THREE.BackSide,
      additive: true,
    }),
  )
  mesh.name = 'twin-starfield-nebula'
  mesh.renderOrder = NEBULA_RENDER_ORDER
  return mesh
}

/** 星空装饰效果，包含星点与可选星云层。 */
class StarfieldEffect implements Effect {
  readonly group = new THREE.Group()
  private readonly points: THREE.Points | null
  private readonly nebula: THREE.Mesh | null
  private readonly spin: number

  /**
   * 创建星空特效实例。
   * @param config 星空特效配置
   */
  constructor(config: TwinStarfield) {
    this.group.name = 'twin-starfield'
    this.spin = config.speed * STAR_SPIN_RATE
    this.points = createStars(config.density)
    this.nebula = config.nebula ? createNebula() : null
    if (this.points !== null) this.group.add(this.points)
    if (this.nebula !== null) this.group.add(this.nebula)
  }

  /**
   * 按模型体量缩放星空球壳半径。
   * @param diagonal 模型包围盒对角线长度
   */
  setWorldScale(diagonal: number): void {
    this.points?.scale.setScalar(diagonal * STAR_SHELL_RATIO)
    this.nebula?.scale.setScalar(diagonal * NEBULA_SHELL_RATIO)
  }

  /**
   * 推进星空自转角度。
   * @param step 本帧经过秒数
   */
  update(step: number): void {
    this.group.rotation.y += this.spin * step
  }
}

/** 底座舞台单个子件及层级序号。 */
interface StagePart {
  object: THREE.Object3D
  /** 子件共面抬升层号。 */
  layer: number
}

/**
 * 将网格对象旋转至水平面平铺。
 * @param mesh 目标网格对象
 */
function layFlat<T extends THREE.Mesh>(mesh: T): T {
  mesh.rotation.x = -Math.PI / 2
  return mesh
}

/**
 * 按反射档位创建底座水平反射平面。
 * @param mode 反射效果档位
 * @param color 底座基准色
 */
function createReflection(
  mode: TwinPedestal['reflection'],
  color: THREE.Color,
): Reflector | null {
  if (mode === 'none') return null

  const soft = mode === 'soft'
  const textureSize = soft ? SOFT_REFLECTION_SIZE : MIRROR_REFLECTION_SIZE
  const reflector = layFlat(
    new Reflector(new THREE.CircleGeometry(1, GROUND_SEGMENTS), {
      color,
      textureWidth: textureSize,
      textureHeight: textureSize,
      clipBias: REFLECTION_CLIP_BIAS,
      multisample: soft ? 0 : 4,
      shader: {
        name: 'TwinPedestalReflection',
        uniforms: {
          color: { value: null },
          tDiffuse: { value: null },
          textureMatrix: { value: null },
          uOpacity: {
            value: soft ? SOFT_REFLECTION_OPACITY : MIRROR_REFLECTION_OPACITY,
          },
          uBlur: {
            value: soft ? SOFT_REFLECTION_BLUR : MIRROR_REFLECTION_BLUR,
          },
          uTexelSize: {
            value: new THREE.Vector2(1 / textureSize, 1 / textureSize),
          },
        },
        vertexShader: REFLECTION_VERTEX,
        fragmentShader: REFLECTION_FRAGMENT,
      },
    }),
  )
  reflector.name = 'twin-pedestal-reflection'
  const material = reflector.material
  if (material instanceof THREE.ShaderMaterial) {
    material.transparent = true
    material.depthWrite = false
    material.side = THREE.DoubleSide
  }
  return reflector
}

/**
 * 创建底座径向渐变地面网格。
 * @param color 渐变地面颜色
 */
function createGround(color: THREE.Color): THREE.Mesh {
  const mesh = layFlat(
    new THREE.Mesh(
      new THREE.CircleGeometry(1, GROUND_SEGMENTS),
      createEffectMaterial({
        fragment: RADIAL_FRAGMENT,
        uniforms: glowUniforms(color.clone(), GROUND_OPACITY),
        side: THREE.DoubleSide,
        additive: true,
      }),
    ),
  )
  mesh.name = 'twin-pedestal-ground'
  return mesh
}

/** 创建模型底部的接触阴影圆面。 */
function createContactShadow(): THREE.Mesh {
  const mesh = layFlat(
    new THREE.Mesh(
      new THREE.CircleGeometry(SHADOW_RADIUS_RATIO, GROUND_SEGMENTS),
      createEffectMaterial({
        fragment: RADIAL_FRAGMENT,
        uniforms: glowUniforms(new THREE.Color(0x000000), SHADOW_OPACITY),
        side: THREE.DoubleSide,
        additive: false,
      }),
    ),
  )
  mesh.name = 'twin-pedestal-shadow'
  return mesh
}

/** 底座舞台装饰效果，按配置构建反射、地面、网格、圆环与接触阴影。 */
class PedestalEffect implements Effect {
  readonly group = new THREE.Group()
  private readonly parts: StagePart[] = []
  private readonly radiusFactor: number
  private readonly reflection: Reflector | null

  /**
   * 创建底座舞台特效实例。
   * @param config 底座舞台配置
   * @param host 用于解析主题变量的宿主元素
   */
  constructor(config: TwinPedestal, host: HTMLElement | null) {
    this.group.name = 'twin-pedestal'
    this.radiusFactor = config.radius
    const color =
      resolveColorSpec(config.color, host) ?? new THREE.Color(COLOR_FALLBACK)
    this.reflection = createReflection(config.reflection, color)
    if (this.reflection !== null) this.addPart(this.reflection, 0)
    if (config.gradientGround) this.addPart(createGround(color), 1)
    if (config.grid) this.addPart(createPedestalGrid(color), 2)
    if (config.ring) this.addPart(createPedestalRing(color), 3)
    if (config.contactShadow) this.addPart(createContactShadow(), 4)
  }

  /**
   * 按模型体量缩放底座各层半径与抬升高度。
   * @param diagonal 模型包围盒对角线长度
   */
  setWorldScale(diagonal: number): void {
    const footprintRadius = clamp(
      diagonal * FOOTPRINT_RATIO,
      MIN_STAGE_RADIUS,
      MAX_STAGE_FOOTPRINT_RADIUS,
    )
    const radius = Math.max(
      MIN_STAGE_RADIUS,
      footprintRadius * this.radiusFactor,
    )
    for (const part of this.parts) {
      part.object.scale.setScalar(radius)
      part.object.position.y = radius * COPLANAR_STEP * part.layer
    }
  }

  /** 静态底座帧更新空实现。 */
  update(): void {
    return
  }

  /** 释放反射平面持有的离屏渲染目标。 */
  dispose(): void {
    this.reflection?.getRenderTarget().dispose()
  }

  /**
   * 注册底座子件及其共面层号。
   * @param object 底座子件对象
   * @param layer 层级序号
   */
  private addPart(object: THREE.Object3D, layer: number): void {
    this.parts.push({ object, layer })
    this.group.add(object)
  }
}

/**
 * 创建柱状包裹光柱网格。
 * @param uniforms 扫描光柱着色器参数
 */
function createBeam(uniforms: ScanUniforms): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(1, 1, 1, BEAM_SEGMENTS, 1, true),
    createEffectMaterial({
      fragment: COLUMN_FRAGMENT,
      uniforms,
      side: THREE.DoubleSide,
      additive: true,
    }),
  )
  mesh.name = 'twin-light-beam'
  return mesh
}

/**
 * 创建半球能量罩网格。
 * @param uniforms 扫描光柱着色器参数
 */
function createDome(uniforms: ScanUniforms): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(
      1,
      DOME_SEGMENTS_H,
      DOME_SEGMENTS_V,
      0,
      Math.PI * 2,
      0,
      Math.PI / 2,
    ),
    createEffectMaterial({
      fragment: COLUMN_FRAGMENT,
      uniforms,
      side: THREE.DoubleSide,
      additive: true,
    }),
  )
  mesh.name = 'twin-light-dome'
  return mesh
}

/** 包裹光柱或能量罩扫描特效。 */
class LightColumnEffect implements Effect {
  readonly group = new THREE.Group()
  private readonly uniforms: ScanUniforms
  private readonly mesh: THREE.Mesh
  private readonly isDome: boolean
  private readonly heightFactor: number
  private readonly rate: number
  private readonly loop: boolean
  private progress = 0

  /**
   * 创建包裹光柱或能量罩特效实例。
   * @param config 光柱特效配置
   * @param host 用于解析主题变量的宿主元素
   */
  constructor(config: TwinLightColumn, host: HTMLElement | null) {
    this.group.name = 'twin-light-column'
    const color =
      resolveColorSpec(config.color, host) ?? new THREE.Color(COLOR_FALLBACK)
    this.uniforms = {
      uColor: { value: color },
      uOpacity: { value: Math.min(1, COLUMN_BASE_OPACITY * config.intensity) },
      uProgress: { value: 0 },
    }
    this.isDome = config.mode === 'dome'
    this.heightFactor = config.height
    this.rate = config.speed * SCAN_RATE
    this.loop = config.rise === 'loop'
    this.mesh = this.isDome
      ? createDome(this.uniforms)
      : createBeam(this.uniforms)
    this.group.add(this.mesh)
  }

  /**
   * 按模型体量缩放光柱或能量罩尺寸与位置。
   * @param diagonal 模型包围盒对角线长度
   */
  setWorldScale(diagonal: number): void {
    const height =
      clamp(
        diagonal * MODEL_HEIGHT_RATIO,
        MIN_COLUMN_HEIGHT,
        MAX_COLUMN_HEIGHT,
      ) * this.heightFactor
    const footprint = clamp(
      diagonal * FOOTPRINT_RATIO,
      MIN_STAGE_RADIUS,
      MAX_STAGE_FOOTPRINT_RADIUS,
    )
    const radius = Math.max(
      MIN_STAGE_RADIUS * BEAM_RADIUS_RATIO,
      footprint * (this.isDome ? DOME_RADIUS_RATIO : BEAM_RADIUS_RATIO),
    )
    this.mesh.scale.set(radius, height, radius)
    this.mesh.position.y = this.isDome ? 0 : height / 2
  }

  /**
   * 推进光柱扫描进度。
   * @param step 本帧经过秒数
   */
  update(step: number): void {
    if (this.rate === 0) return
    if (!this.loop && this.progress >= 1) return
    const next = this.progress + this.rate * step
    this.progress = this.loop ? next % 1 : Math.min(1, next)
    this.uniforms.uProgress.value = this.progress
  }
}

/** 场景特效管理层，负责按配置增量同步、缩放、更新与释放特效。 */
export class SceneEffectsLayer {
  readonly group = new THREE.Group()
  private readonly effects = new Map<
    keyof TwinSceneEffects,
    { key: string; effect: Effect }
  >()
  private diagonal = 1

  /** 创建场景特效管理层实例。 */
  constructor() {
    this.group.name = 'twin-scene-effects'
  }

  /** 计算当前已绘制底座的水平外接球。 */
  pedestalDisc(): THREE.Sphere | null {
    const group = this.effects.get('pedestal')?.effect.group
    if (!group || group.children.length === 0) return null
    group.updateWorldMatrix(true, true)
    const box = new THREE.Box3().setFromObject(group)
    const radius = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2
    return new THREE.Sphere(box.getCenter(new THREE.Vector3()), radius)
  }

  /**
   * 按配置同步全部特效子层，关闭项立即释放。
   * @param effects 归一化后的场景特效配置
   * @param host 用于解析主题变量的宿主元素
   */
  build(effects: TwinSceneEffects, host: HTMLElement | null = null): void {
    const { starfield, pedestal, lightColumn } = effects
    this.syncEffect(
      'starfield',
      starfield,
      host,
      () => new StarfieldEffect(starfield),
    )
    this.syncEffect(
      'pedestal',
      pedestal,
      host,
      () => new PedestalEffect(pedestal, host),
    )
    this.syncEffect(
      'lightColumn',
      lightColumn,
      host,
      () => new LightColumnEffect(lightColumn, host),
    )
  }

  /**
   * 增量更新单个特效子层实例。
   * @param kind 特效类别键名
   * @param config 该特效配置
   * @param host 宿主元素
   * @param create 特效实例创建函数
   */
  private syncEffect(
    kind: keyof TwinSceneEffects,
    config: TwinSceneEffects[keyof TwinSceneEffects],
    host: HTMLElement | null,
    create: () => Effect,
  ): void {
    if (!config.enabled) return this.remove(kind)
    const tokenColor =
      'color' in config && config.color.startsWith('--')
        ? resolveColorSpec(config.color, host)?.getHex()
        : null
    const key = JSON.stringify([config, tokenColor])
    if (this.effects.get(kind)?.key === key) return
    this.remove(kind)
    const effect = create()
    effect.setWorldScale(this.diagonal)
    this.group.add(effect.group)
    this.effects.set(kind, { key, effect })
  }

  /**
   * 设置整组场景特效的世界坐标基准原点。
   * @param origin 基准原点坐标
   */
  setOrigin(origin: Vec3): void {
    this.group.position.set(origin[0], origin[1], origin[2])
  }

  /**
   * 按模型体量同步全部已启用特效的缩放尺寸。
   * @param modelDiagonal 模型包围盒对角线长度
   */
  setWorldScale(modelDiagonal: number): void {
    this.diagonal =
      Number.isFinite(modelDiagonal) && modelDiagonal > 0 ? modelDiagonal : 1
    for (const { effect } of this.effects.values())
      effect.setWorldScale(this.diagonal)
  }

  /**
   * 推进全部已启用特效的帧动画。
   * @param deltaSeconds 本帧经过秒数
   */
  update(deltaSeconds: number): void {
    const step =
      Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? deltaSeconds : 0
    if (step === 0) return
    for (const { effect } of this.effects.values()) effect.update(step)
  }

  /** 释放全部场景特效资源。 */
  dispose(): void {
    for (const kind of this.effects.keys()) this.remove(kind)
  }

  /**
   * 移除并释放指定类别的特效实例。
   * @param kind 特效类别键名
   */
  private remove(kind: keyof TwinSceneEffects): void {
    const entry = this.effects.get(kind)
    if (entry === undefined) return
    this.group.remove(entry.effect.group)
    entry.effect.dispose?.()
    disposeSceneGraph(entry.effect.group)
    this.effects.delete(kind)
  }
}

/**
 * 将数值限制在给定闭区间内。
 * @param value 待限制数值
 * @param low 区间下界
 * @param high 区间上界
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}
