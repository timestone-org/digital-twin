/** @fileoverview 热力学与加湿图层，展示舱体能量幕帘、漂移粒子、管路脉冲、雾锥与自发光联动。 */
import * as THREE from 'three'

import { createSoftMistTexture } from './textures'
import type { ModelThemeController } from './themeController'
import type {
  ThermalChamberSpec,
  ThermalLayerSpec,
  ThermalMistSpec,
  ThermalPipeSpec,
} from './schema'

// 幕帘顶点着色器
const SHIMMER_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

// 幕帘片元着色器
const SHIMMER_FRAG = /* glsl */ `
uniform float uTime;
uniform float uIntensity;
uniform float uDir;
uniform vec3 uColorA;
uniform vec3 uColorB;
varying vec2 vUv;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p *= 2.05;
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = vec2(vUv.x * 3.5, vUv.y * 2.6 - uTime * uDir * 0.72);
  float n = fbm(uv);
  float edgeX = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x);
  float edgeY = smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.78, vUv.y);
  vec3 col = mix(uColorB, uColorA, n);
  float alpha = n * edgeX * edgeY * uIntensity * 0.52;
  gl_FragColor = vec4(col, alpha);
}
`

// 管路流光顶点着色器
const PIPE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

// 管路流光片元着色器
const PIPE_FRAG = /* glsl */ `
uniform float uTime;
uniform float uIntensity;
uniform vec3 uColor;
varying vec2 vUv;
void main() {
  float band = fract(vUv.x * 3.0 - uTime);
  float pulse = smoothstep(0.0, 0.22, band) * smoothstep(0.72, 0.28, band);
  vec3 col = uColor * (0.45 + 1.15 * pulse);
  float alpha = (0.16 + 0.78 * pulse) * uIntensity;
  gl_FragColor = vec4(col, alpha);
}
`

// 漂移粒子顶点着色器
const DRIFT_VERT = /* glsl */ `
attribute float aSize;
uniform float uWorldScale;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uWorldScale * (300.0 / max(0.25, -mv.z)), 2.0, 26.0);
  gl_Position = projectionMatrix * mv;
}
`

// 漂移粒子片元着色器
const DRIFT_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uColor;
uniform float uOpacity;
void main() {
  vec4 tex = texture2D(uMap, gl_PointCoord);
  if (tex.a < 0.02) discard;
  gl_FragColor = vec4(uColor, tex.a * uOpacity);
}
`

/** 热力腔体粒子系统运行时记录。 */
interface ChamberParticlesRuntime {
  spec: NonNullable<ThermalChamberSpec['particles']>
  geo: THREE.BufferGeometry
  mat: THREE.ShaderMaterial
  uniforms: { uWorldScale: { value: number }; uOpacity: { value: number } }
  positions: Float32Array
  speeds: Float32Array
}

/** 单个热力腔体运行时记录。 */
interface ChamberRuntime {
  spec: ThermalChamberSpec
  light: THREE.PointLight
  curtainGeos: THREE.PlaneGeometry[]
  curtainMats: THREE.ShaderMaterial[]
  curtainUniforms: { uTime: { value: number }; uIntensity: { value: number } }[]
  particles: ChamberParticlesRuntime | null
}

/** 热力管路流光运行时记录。 */
interface PipeRuntime {
  spec: ThermalPipeSpec
  geometries: THREE.TubeGeometry[]
  material: THREE.ShaderMaterial
  uniforms: { uTime: { value: number }; uIntensity: { value: number } }
}

/** 喷雾加湿效果运行时记录。 */
interface MistRuntime {
  spec: ThermalMistSpec
  cones: THREE.Mesh[]
  coneGeo: THREE.ConeGeometry
  coneMat: THREE.MeshBasicMaterial
  dropletGeo: THREE.BufferGeometry
  dropletMat: THREE.ShaderMaterial
  dropletUniforms: {
    uWorldScale: { value: number }
    uOpacity: { value: number }
  }
  positions: Float32Array
  velocities: Float32Array
}

/**
 * 基于种子状态生成可复现伪随机数。
 * @param seed 随机数状态引用
 */
function nextRand(seed: { v: number }): number {
  seed.v = (seed.v * 1664525 + 1013904223) % 4294967296
  return seed.v / 4294967296
}

/** 渲染舱体热力学特效、管路脉冲、加湿雾锥与关联材质自发光。 */
export class ThermalLayer {
  readonly group = new THREE.Group()
  private readonly mistTex: THREE.Texture
  private readonly chambers: ChamberRuntime[] = []
  private readonly pipes: PipeRuntime[] = []
  private mist: MistRuntime | null = null
  private readonly tmpColor = new THREE.Color()

  /**
   * 根据热力图层配置初始化舱体、管路与加湿雾效。
   * @param spec 热力图层配置
   * @param theme 主题控制器
   */
  constructor(
    spec: ThermalLayerSpec,
    private readonly theme: ModelThemeController,
  ) {
    this.group.name = `effect-layer-${spec.key}`
    this.mistTex = createSoftMistTexture()
    for (const c of spec.chambers) this.chambers.push(this.buildChamber(c))
    for (const p of spec.pipes) this.pipes.push(this.buildPipe(p))
    if (spec.mist !== null) this.mist = this.buildMist(spec.mist)
  }

  /**
   * 为指定热力腔体创建能量幕帘平面。
   * @param spec 热力腔体配置
   */
  private buildChamberCurtains(spec: ThermalChamberSpec): {
    curtainGeos: THREE.PlaneGeometry[]
    curtainMats: THREE.ShaderMaterial[]
    curtainUniforms: {
      uTime: { value: number }
      uIntensity: { value: number }
    }[]
  } {
    const curtainGeos: THREE.PlaneGeometry[] = []
    const curtainMats: THREE.ShaderMaterial[] = []
    const curtainUniforms: {
      uTime: { value: number }
      uIntensity: { value: number }
    }[] = []
    for (const c of spec.curtains) {
      const geo = new THREE.PlaneGeometry(c.size[0], c.size[1])
      const uni = {
        uTime: { value: 0 },
        uIntensity: { value: 0 },
        uDir: { value: spec.flowDir },
        uColorA: { value: new THREE.Color(spec.color) },
        uColorB: { value: new THREE.Color(spec.secondaryColor) },
      }
      const mat = new THREE.ShaderMaterial({
        vertexShader: SHIMMER_VERT,
        fragmentShader: SHIMMER_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: uni,
      })
      const mesh = new THREE.Mesh(geo, mat)
      mesh.position.set(...c.position)
      mesh.rotation.y = THREE.MathUtils.degToRad(c.rotationY)
      mesh.renderOrder = 4
      this.group.add(mesh)
      curtainGeos.push(geo)
      curtainMats.push(mat)
      curtainUniforms.push(uni)
    }
    return { curtainGeos, curtainMats, curtainUniforms }
  }

  /**
   * 根据位置、尺寸与颜色创建柔光粒子点群。
   * @param positions 粒子位置缓冲
   * @param sizes 粒子尺寸缓冲
   * @param color 粒子颜色值
   */
  private createParticlePoints(
    positions: Float32Array,
    sizes: Float32Array,
    color: string,
  ): {
    geo: THREE.BufferGeometry
    mat: THREE.ShaderMaterial
    uniforms: { uWorldScale: { value: number }; uOpacity: { value: number } }
  } {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
    const uniforms = {
      uMap: { value: this.mistTex },
      uColor: { value: new THREE.Color(color) },
      uWorldScale: { value: 1 },
      uOpacity: { value: 0 },
    }
    const mat = new THREE.ShaderMaterial({
      vertexShader: DRIFT_VERT,
      fragmentShader: DRIFT_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms,
    })
    const pts = new THREE.Points(geo, mat)
    pts.frustumCulled = false
    pts.renderOrder = 5
    this.group.add(pts)
    return { geo, mat, uniforms }
  }

  /**
   * 为指定热力腔体创建漂移粒子系统。
   * @param spec 热力腔体配置
   */
  private buildChamberParticles(
    spec: ThermalChamberSpec,
  ): ChamberParticlesRuntime | null {
    const pSpec = spec.particles
    if (pSpec === null) return null
    const seed = { v: 901 + this.chambers.length * 97 }
    const positions = new Float32Array(pSpec.count * 3)
    const speeds = new Float32Array(pSpec.count)
    const sizes = new Float32Array(pSpec.count)
    for (let i = 0; i < pSpec.count; i++) {
      positions[i * 3] = THREE.MathUtils.lerp(
        pSpec.boundsMin[0],
        pSpec.boundsMax[0],
        nextRand(seed),
      )
      positions[i * 3 + 1] = THREE.MathUtils.lerp(
        pSpec.boundsMin[1],
        pSpec.boundsMax[1],
        nextRand(seed),
      )
      positions[i * 3 + 2] = THREE.MathUtils.lerp(
        pSpec.boundsMin[2],
        pSpec.boundsMax[2],
        nextRand(seed),
      )
      speeds[i] = pSpec.speed * (0.6 + nextRand(seed) * 0.8)
      sizes[i] = pSpec.size * (0.65 + nextRand(seed) * 0.7)
    }
    const cloud = this.createParticlePoints(positions, sizes, spec.color)
    return { spec: pSpec, ...cloud, positions, speeds }
  }

  /**
   * 构建单个热力腔体的灯光、幕帘与粒子组件。
   * @param spec 热力腔体配置
   */
  private buildChamber(spec: ThermalChamberSpec): ChamberRuntime {
    const light = new THREE.PointLight(
      new THREE.Color(spec.color),
      0,
      spec.lightDistance,
      1.6,
    )
    light.position.set(...spec.lightPos)
    this.group.add(light)
    return {
      spec,
      light,
      ...this.buildChamberCurtains(spec),
      particles: this.buildChamberParticles(spec),
    }
  }

  /**
   * 构建单条热力管路流光组件。
   * @param spec 热力管路配置
   */
  private buildPipe(spec: ThermalPipeSpec): PipeRuntime {
    const uniforms = {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uColor: { value: new THREE.Color(spec.color) },
    }
    const material = new THREE.ShaderMaterial({
      vertexShader: PIPE_VERT,
      fragmentShader: PIPE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms,
    })
    const geometries: THREE.TubeGeometry[] = []
    for (const pts of spec.paths) {
      const curve = new THREE.CatmullRomCurve3(
        pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
      )
      const geo = new THREE.TubeGeometry(curve, 36, spec.radius, 6, false)
      geometries.push(geo)
      const mesh = new THREE.Mesh(geo, material)
      mesh.renderOrder = 5
      this.group.add(mesh)
    }
    return { spec, geometries, material, uniforms }
  }

  /**
   * 构建喷雾加湿喷嘴阵列的雾锥网格集合。
   * @param spec 加湿雾效配置
   */
  private buildMistCones(spec: ThermalMistSpec): {
    cones: THREE.Mesh[]
    coneGeo: THREE.ConeGeometry
    coneMat: THREE.MeshBasicMaterial
  } {
    const coneGeo = new THREE.ConeGeometry(
      spec.coneRadius,
      spec.coneHeight,
      12,
      1,
      true,
    )
    coneGeo.rotateZ(-Math.PI / 2)
    coneGeo.translate(spec.coneHeight / 2, 0, 0)
    const coneMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(spec.color),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
    const cones: THREE.Mesh[] = []
    for (let r = 0; r < spec.rows; r++) {
      const fy = spec.rows <= 1 ? 0.5 : r / (spec.rows - 1)
      const y = THREE.MathUtils.lerp(spec.yMin, spec.yMax, fy)
      for (let c = 0; c < spec.cols; c++) {
        const fz = spec.cols <= 1 ? 0.5 : c / (spec.cols - 1)
        const mesh = new THREE.Mesh(coneGeo, coneMat)
        mesh.position.set(
          spec.nozzleX,
          y,
          THREE.MathUtils.lerp(spec.zMin, spec.zMax, fz),
        )
        mesh.renderOrder = 4
        this.group.add(mesh)
        cones.push(mesh)
      }
    }
    return { cones, coneGeo, coneMat }
  }

  /**
   * 构建喷雾加湿的雾锥与雾滴粒子系统。
   * @param spec 加湿雾效配置
   */
  private buildMist(spec: ThermalMistSpec): MistRuntime {
    const { cones, coneGeo, coneMat } = this.buildMistCones(spec)
    const seed = { v: 4242 }
    const count = spec.dropletCount
    const positions = new Float32Array(count * 3)
    const velocities = new Float32Array(count * 3)
    const sizes = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      positions[i * 3] = THREE.MathUtils.lerp(
        spec.dropletBoundsMin[0],
        spec.dropletBoundsMax[0],
        nextRand(seed),
      )
      positions[i * 3 + 1] = THREE.MathUtils.lerp(
        spec.dropletBoundsMin[1],
        spec.dropletBoundsMax[1],
        nextRand(seed),
      )
      positions[i * 3 + 2] = THREE.MathUtils.lerp(
        spec.dropletBoundsMin[2],
        spec.dropletBoundsMax[2],
        nextRand(seed),
      )
      velocities[i * 3] = 0.75 + nextRand(seed) * 0.9
      velocities[i * 3 + 1] = (nextRand(seed) - 0.45) * 0.25
      velocities[i * 3 + 2] = (nextRand(seed) - 0.5) * 0.2
      sizes[i] = spec.dropletSize * (0.65 + nextRand(seed) * 0.85)
    }
    const cloud = this.createParticlePoints(positions, sizes, spec.color)
    return {
      spec,
      cones,
      coneGeo,
      coneMat,
      dropletGeo: cloud.geo,
      dropletMat: cloud.mat,
      dropletUniforms: cloud.uniforms,
      positions,
      velocities,
    }
  }

  /**
   * 按当前帧变量推进各舱体热力学、管路脉冲与加湿雾效。
   * @param deltaS 帧间隔秒数
   * @param elapsedS 累计运行秒数
   * @param readVar 变量读取函数
   * @param worldScale 世界缩放系数
   * @param motionScale 动效速率系数
   */
  update(
    deltaS: number,
    elapsedS: number,
    readVar: (key: string) => number,
    worldScale: number,
    motionScale: number,
  ): void {
    const ctx = {
      deltaS,
      elapsedS,
      readVar,
      worldScale: Math.max(0.01, worldScale),
      motionScale,
    }
    for (const c of this.chambers) this.updateChamber(c, ctx)
    for (const p of this.pipes) {
      const val = readVar(p.spec.intensityVar)
      const ratio = Math.min(1, Math.max(0, val / p.spec.maxValue))
      p.uniforms.uTime.value = elapsedS * p.spec.speed * motionScale
      p.uniforms.uIntensity.value = ratio > 0.01 ? 0.25 + 0.75 * ratio : 0
    }
    if (this.mist !== null) this.updateMist(this.mist, ctx)
  }

  /**
   * 更新热力腔体关联材质的脉冲自发光强度。
   * @param c 腔体运行时记录
   * @param active 是否达到激活阈值
   * @param ratio 归一化强度比例
   * @param elapsedS 累计运行秒数
   * @param motionScale 动效速率系数
   */
  private updateChamberEmissive(
    c: ChamberRuntime,
    active: boolean,
    ratio: number,
    elapsedS: number,
    motionScale: number,
  ): void {
    for (const target of c.spec.emissiveMaterials) {
      this.tmpColor.set(target.baseColor)
      const wave = Math.sin(elapsedS * target.pulseFreq * motionScale)
      const pulse =
        target.baseIntensity *
        (0.2 + 0.8 * ratio) *
        (1 + target.pulseAmp * wave)
      for (const mat of this.theme.materialsNamed(target.materialName)) {
        mat.emissive.copy(this.tmpColor)
        mat.emissiveIntensity = active ? pulse : target.baseIntensity * 0.15
      }
    }
  }

  /**
   * 将数值在上下界之间循环回绕。
   * @param value 当前数值
   * @param low 下界
   * @param high 上界
   */
  private wrapRange(value: number, low: number, high: number): number {
    if (value > high) return low
    return value < low ? high : value
  }

  /**
   * 推进热力腔体漂移粒子的位置与可见度。
   * @param c 腔体运行时记录
   * @param ratio 归一化强度比例
   * @param ctx 帧更新参数上下文
   */
  private updateChamberParticles(
    c: ChamberRuntime,
    ratio: number,
    ctx: { deltaS: number; worldScale: number; motionScale: number },
  ): void {
    const p = c.particles
    if (p === null) return
    p.uniforms.uWorldScale.value = ctx.worldScale
    p.uniforms.uOpacity.value = ratio * 0.78
    if (ratio <= 0.01) return
    const [minX, maxX] = [p.spec.boundsMin[0], p.spec.boundsMax[0]]
    const [minY, maxY] = [p.spec.boundsMin[1], p.spec.boundsMax[1]]
    const yScale = c.spec.flowDir * ctx.deltaS * (0.4 + ratio) * ctx.motionScale
    const xStep = p.spec.driftX * ctx.deltaS * (0.4 + ratio) * ctx.motionScale
    for (let i = 0; i < p.speeds.length; i++) {
      const yIdx = i * 3 + 1
      p.positions[yIdx] = this.wrapRange(
        (p.positions[yIdx] ?? minY) + (p.speeds[i] ?? 0.5) * yScale,
        minY,
        maxY,
      )
      if (xStep !== 0) {
        const xIdx = i * 3
        p.positions[xIdx] = this.wrapRange(
          (p.positions[xIdx] ?? minX) + xStep,
          minX,
          maxX,
        )
      }
    }
    const attr = p.geo.getAttribute('position')
    if (attr instanceof THREE.BufferAttribute) attr.needsUpdate = true
  }

  /**
   * 更新单个热力腔体的灯光、幕帘、自发光与粒子状态。
   * @param c 腔体运行时记录
   * @param ctx 帧更新参数上下文
   */
  private updateChamber(
    c: ChamberRuntime,
    ctx: {
      deltaS: number
      elapsedS: number
      readVar: (key: string) => number
      worldScale: number
      motionScale: number
    },
  ): void {
    const raw = ctx.readVar(c.spec.intensityVar)
    const raw2 =
      c.spec.secondaryIntensityVar !== ''
        ? ctx.readVar(c.spec.secondaryIntensityVar)
        : 0
    const combined = Math.max(raw, raw2 * 0.85)
    const active = raw >= c.spec.minThreshold || raw2 >= c.spec.minThreshold
    const ratio = active
      ? Math.min(1, Math.max(0, combined / c.spec.maxValue))
      : 0
    c.light.distance = c.spec.lightDistance * ctx.worldScale
    c.light.intensity =
      ratio *
      c.spec.lightIntensity *
      (0.85 + 0.15 * Math.sin(ctx.elapsedS * 3.1))
    for (const uni of c.curtainUniforms) {
      uni.uTime.value = ctx.elapsedS * ctx.motionScale
      uni.uIntensity.value = ratio
    }
    this.updateChamberEmissive(c, active, ratio, ctx.elapsedS, ctx.motionScale)
    this.updateChamberParticles(c, ratio, ctx)
  }

  /**
   * 数值越界时将其重置到区间中点。
   * @param value 当前数值
   * @param low 下界
   * @param high 上界
   */
  private clampCenter(value: number, low: number, high: number): number {
    return value < low || value > high ? (low + high) * 0.5 : value
  }

  /**
   * 推进加湿雾滴粒子的位置更新。
   * @param m 加湿运行时记录
   * @param ratio 归一化强度比例
   * @param ctx 帧更新参数上下文
   */
  private stepMistDroplets(
    m: MistRuntime,
    ratio: number,
    ctx: { deltaS: number; motionScale: number },
  ): void {
    const minB = m.spec.dropletBoundsMin
    const maxB = m.spec.dropletBoundsMax
    const stepX = ctx.deltaS * (0.4 + ratio) * ctx.motionScale
    const stepYZ = ctx.deltaS * ctx.motionScale
    const count = m.positions.length / 3
    for (let i = 0; i < count; i++) {
      const o = i * 3
      const nextX =
        (m.positions[o] ?? minB[0]) + (m.velocities[o] ?? 0.8) * stepX
      const nextY =
        (m.positions[o + 1] ?? minB[1]) + (m.velocities[o + 1] ?? 0) * stepYZ
      const nextZ =
        (m.positions[o + 2] ?? minB[2]) + (m.velocities[o + 2] ?? 0) * stepYZ
      m.positions[o] = nextX > maxB[0] ? minB[0] : nextX
      m.positions[o + 1] = this.clampCenter(nextY, minB[1], maxB[1])
      m.positions[o + 2] = this.clampCenter(nextZ, minB[2], maxB[2])
    }
    const attr = m.dropletGeo.getAttribute('position')
    if (attr instanceof THREE.BufferAttribute) attr.needsUpdate = true
  }

  /**
   * 更新喷雾雾锥呼吸动画与雾滴粒子系统。
   * @param m 加湿运行时记录
   * @param ctx 帧更新参数上下文
   */
  private updateMist(
    m: MistRuntime,
    ctx: {
      deltaS: number
      elapsedS: number
      readVar: (key: string) => number
      worldScale: number
      motionScale: number
    },
  ): void {
    const raw = ctx.readVar(m.spec.intensityVar)
    const ratio = Math.min(1, Math.max(0, raw / m.spec.maxValue))
    const active = ratio > 0.01
    m.coneMat.opacity = active ? 0.08 + 0.16 * ratio : 0
    m.dropletUniforms.uWorldScale.value = ctx.worldScale
    m.dropletUniforms.uOpacity.value = active ? 0.25 + 0.55 * ratio : 0
    m.cones.forEach((cone, i) => {
      cone.visible = active
      if (!active) return
      const breathe = 0.92 + 0.14 * Math.sin(ctx.elapsedS * 4.2 + i * 0.7)
      cone.scale.set(breathe, 0.8 + 0.35 * ratio, 0.8 + 0.35 * ratio)
    })
    if (active) this.stepMistDroplets(m, ratio, ctx)
  }

  /** 销毁图层全部资源并从父节点移除。 */
  dispose(): void {
    this.group.removeFromParent()
    for (const c of this.chambers) {
      for (const g of c.curtainGeos) g.dispose()
      for (const m of c.curtainMats) m.dispose()
      c.particles?.geo.dispose()
      c.particles?.mat.dispose()
    }
    this.chambers.length = 0
    for (const p of this.pipes) {
      for (const g of p.geometries) g.dispose()
      p.material.dispose()
    }
    this.pipes.length = 0
    if (this.mist !== null) {
      this.mist.coneGeo.dispose()
      this.mist.coneMat.dispose()
      this.mist.dropletGeo.dispose()
      this.mist.dropletMat.dispose()
      this.mist = null
    }
    this.mistTex.dispose()
  }
}
