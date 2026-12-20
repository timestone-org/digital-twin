/** @fileoverview 三维气流图层，展示多支路风道流线、变色气流粒子与流动方向箭头。 */
import * as THREE from 'three'

import { createChevronTexture } from './textures'
import type {
  AirflowChevronSegmentSpec,
  AirflowLayerSpec,
  AirflowStreamlineSpec,
} from './schema'

// 气流丝带顶点着色器
const RIBBON_VERT = /* glsl */ `
varying vec2 vUv;
varying float vLocalX;
void main() {
  vUv = uv;
  vLocalX = position.x;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

// 气流丝带片元着色器
const RIBBON_FRAG = /* glsl */ `
uniform float uTime;
uniform float uPhase;
uniform float uSpeed;
uniform float uOpacity;
uniform float uCool;
uniform float uHeat;
uniform float uCoolX;
uniform float uHeatX;
uniform vec3 uColorIntake;
uniform vec3 uColorCool;
uniform vec3 uColorHeat;
uniform vec3 uColorNeutral;
varying vec2 vUv;
varying float vLocalX;

void main() {
  float flow = fract(vUv.x * 2.6 - uTime * uSpeed + uPhase);
  float pulse = smoothstep(0.0, 0.25, flow) * smoothstep(0.95, 0.42, flow);
  float core = 0.22 + 0.78 * pulse;
  float edgeFade = smoothstep(0.0, 0.06, vUv.x) * smoothstep(1.0, 0.94, vUv.x);

  float coolPass = smoothstep(uCoolX - 0.55, uCoolX + 0.55, vLocalX);
  float heatPass = smoothstep(uHeatX - 0.55, uHeatX + 0.55, vLocalX);

  float neutralAmt = coolPass * max(0.0, 1.0 - max(uCool, uHeat)) * 0.85;
  vec3 col = mix(uColorIntake, uColorNeutral, neutralAmt);
  col = mix(col, uColorCool, coolPass * uCool);
  col = mix(col, uColorHeat, heatPass * uHeat);
  col += vec3(0.18, 0.24, 0.30) * pow(pulse, 3.0);

  gl_FragColor = vec4(col, core * edgeFade * uOpacity);
}
`

// 气流粒子顶点着色器
const PARTICLE_VERT = /* glsl */ `
attribute float aSize;
attribute vec3 aColor;
uniform float uWorldScale;
varying vec3 vColor;
void main() {
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float depth = max(0.25, -mv.z);
  gl_PointSize = clamp(aSize * uWorldScale * (320.0 / depth), 1.5, 22.0);
  gl_Position = projectionMatrix * mv;
}
`

// 气流粒子片元着色器
const PARTICLE_FRAG = /* glsl */ `
uniform float uOpacity;
varying vec3 vColor;
void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float d = dot(c, c);
  if (d > 0.25) discard;
  float alpha = exp(-d * 14.0) * uOpacity;
  gl_FragColor = vec4(vColor, alpha);
}
`

/** 气流丝带运行时条目。 */
interface RibbonEntry {
  mesh: THREE.Mesh
  geometry: THREE.TubeGeometry
  material: THREE.ShaderMaterial
  uniforms: {
    uTime: { value: number }
    uPhase: { value: number }
    uSpeed: { value: number }
    uOpacity: { value: number }
    uCool: { value: number }
    uHeat: { value: number }
    uCoolX: { value: number }
    uHeatX: { value: number }
    uColorIntake: { value: THREE.Color }
    uColorCool: { value: THREE.Color }
    uColorHeat: { value: THREE.Color }
    uColorNeutral: { value: THREE.Color }
  }
  speedMul: number
  branch: AirflowStreamlineSpec['branch']
}

/** 气流粒子轨迹状态。 */
interface ParticleTrack {
  curveIdx: number
  branch: AirflowStreamlineSpec['branch']
  t: number
  speed: number
  jitterY: number
  jitterZ: number
  swirlAngle: number
}

/** 流动方向箭头运行时条目。 */
interface ChevronEntry {
  mesh: THREE.Mesh
  material: THREE.MeshBasicMaterial
  curve: THREE.CatmullRomCurve3
  offset: number
  colorMode: AirflowChevronSegmentSpec['colorMode']
  branch: AirflowChevronSegmentSpec['branch']
}

/** 单帧气流驱动参数快照。 */
interface AirflowFrameState {
  deltaS: number
  worldScale: number
  motionScale: number
  supplySpeed: number
  returnSpeed: number
  mainGain: number
  freshGain: number
  exhaustGain: number
  returnGain: number
  cool: number
  heat: number
}

const UP = new THREE.Vector3(0, 1, 0) // 世界坐标上方向向量

/**
 * 将三维控制点数组转换为平滑曲线。
 * @param points 三维控制点列表
 */
function toCurve(
  points: readonly [number, number, number][],
): THREE.CatmullRomCurve3 {
  return new THREE.CatmullRomCurve3(
    points.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
  )
}

/**
 * 基于外部种子生成可复现的伪随机数。
 * @param seedRef 随机数状态引用
 */
function deterministicRand(seedRef: { v: number }): number {
  seedRef.v = (seedRef.v * 1664525 + 1013904223) % 4294967296
  return seedRef.v / 4294967296
}

/**
 * 读取并归一化指定变量值。
 * @param readVar 变量读取函数
 * @param key 变量键名
 * @param max 归一化上限
 */
function readNorm(
  readVar: (key: string) => number,
  key: string,
  max = 100,
): number {
  if (key === '') return 0
  return Math.min(1.6, Math.max(0, readVar(key) / max))
}

/**
 * 读取风阀开度归一化值，缺失时回退至备用键或默认值。
 * @param readVar 变量读取函数
 * @param primary 主风阀变量键名
 * @param fallback 备用风阀变量键名
 * @param defaultVal 默认开度值
 */
function readDamper(
  readVar: (key: string) => number,
  primary: string,
  fallback: string,
  defaultVal: number,
): number {
  if (primary !== '') return readNorm(readVar, primary)
  return fallback !== '' ? readNorm(readVar, fallback) : defaultVal
}

/**
 * 计算速度与风阀开度组合后的有效支路增益。
 * @param speed 归一化风机速度
 * @param damper 归一化风阀开度
 */
function gateGain(speed: number, damper: number): number {
  return speed > 0.02 && damper > 0.02 ? speed * damper : 0
}

/** 渲染三维气流丝带、风道粒子与流动方向箭头，支持多支路风阀与双风机。 */
export class AirflowLayer {
  readonly group = new THREE.Group()
  private readonly curves: THREE.CatmullRomCurve3[] = []
  private readonly curveBranches: AirflowStreamlineSpec['branch'][] = []
  private readonly ribbons: RibbonEntry[] = []
  private readonly tracks: ParticleTrack[] = []
  private readonly chevrons: ChevronEntry[] = []
  private readonly chevronGeo: THREE.PlaneGeometry
  private readonly chevronTex: THREE.Texture
  private particleGeo: THREE.BufferGeometry | null = null
  private particleMat: THREE.ShaderMaterial | null = null
  private particleUniforms: {
    uWorldScale: { value: number }
    uOpacity: { value: number }
  } | null = null
  private positions: Float32Array | null = null
  private colors: Float32Array | null = null
  private readonly intakeCol: THREE.Color
  private readonly coolCol: THREE.Color
  private readonly heatCol: THREE.Color
  private readonly neutralCol: THREE.Color
  private readonly tmpPos = new THREE.Vector3()
  private readonly tmpTan = new THREE.Vector3()
  private readonly tmpCol = new THREE.Color()
  private supplyPhase = 0
  private returnPhase = 0

  /**
   * 根据气流图层配置初始化流线、粒子与方向箭头。
   * @param spec 气流图层配置规范
   */
  constructor(private readonly spec: AirflowLayerSpec) {
    this.group.name = `effect-layer-${spec.key}`
    this.intakeCol = new THREE.Color(spec.intakeColor)
    this.coolCol = new THREE.Color(spec.coolColor)
    this.heatCol = new THREE.Color(spec.heatColor)
    this.neutralCol = new THREE.Color(spec.neutralColor)
    this.chevronTex = createChevronTexture()
    this.chevronGeo = new THREE.PlaneGeometry(1.0, 0.5)

    for (const line of spec.streamlines) this.addStreamline(line)
    if (this.curves.length > 0 && spec.particleCount > 0) this.buildParticles()
    for (const seg of spec.chevrons) this.addChevronSegment(seg)
  }

  /**
   * 添加单条气流丝带及其路径曲线。
   * @param line 流线配置
   */
  private addStreamline(line: AirflowStreamlineSpec): void {
    const curve = toCurve(line.points)
    this.curves.push(curve)
    this.curveBranches.push(line.branch)
    const geometry = new THREE.TubeGeometry(curve, 64, line.radius, 6, false)
    const uniforms = {
      uTime: { value: 0 },
      uPhase: { value: line.phase },
      uSpeed: { value: 0.45 * line.speedMul },
      uOpacity: { value: 0.42 },
      uCool: { value: 0 },
      uHeat: { value: 0 },
      uCoolX: { value: this.spec.coolZoneX },
      uHeatX: { value: this.spec.heatZoneX },
      uColorIntake: { value: this.intakeCol.clone() },
      uColorCool: { value: this.coolCol.clone() },
      uColorHeat: { value: this.heatCol.clone() },
      uColorNeutral: { value: this.neutralCol.clone() },
    }
    const material = new THREE.ShaderMaterial({
      vertexShader: RIBBON_VERT,
      fragmentShader: RIBBON_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.renderOrder = 4
    this.group.add(mesh)
    this.ribbons.push({
      mesh,
      geometry,
      material,
      uniforms,
      speedMul: line.speedMul,
      branch: line.branch,
    })
  }

  /** 初始化气流粒子群及其初始轨迹。 */
  private buildParticles(): void {
    const count = this.spec.particleCount
    const pos = new Float32Array(count * 3)
    const col = new Float32Array(count * 3)
    const sizes = new Float32Array(count)
    const seed = { v: 1337 }
    for (let i = 0; i < count; i++) {
      const curveIdx = i % this.curves.length
      this.tracks.push({
        curveIdx,
        branch: this.curveBranches[curveIdx] ?? 'main',
        t: deterministicRand(seed),
        speed: 0.14 + deterministicRand(seed) * 0.16,
        jitterY: (deterministicRand(seed) - 0.5) * 0.24,
        jitterZ: (deterministicRand(seed) - 0.5) * 0.22,
        swirlAngle: deterministicRand(seed) * Math.PI * 2,
      })
      sizes[i] =
        this.spec.particleSize * (0.65 + deterministicRand(seed) * 0.85)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3))
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
    const uniforms = { uWorldScale: { value: 1 }, uOpacity: { value: 0.85 } }
    const mat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms,
    })
    const pts = new THREE.Points(geo, mat)
    pts.frustumCulled = false
    pts.renderOrder = 5
    this.group.add(pts)
    this.particleGeo = geo
    this.particleMat = mat
    this.particleUniforms = uniforms
    this.positions = pos
    this.colors = col
  }

  /**
   * 为指定路径段创建流动方向箭头。
   * @param seg 方向箭头分段配置
   */
  private addChevronSegment(seg: AirflowChevronSegmentSpec): void {
    const curve = toCurve(seg.points)
    for (let i = 0; i < seg.count; i++) {
      const material = new THREE.MeshBasicMaterial({
        map: this.chevronTex,
        color: this.intakeCol.clone(),
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(this.chevronGeo, material)
      mesh.scale.setScalar(seg.size)
      mesh.renderOrder = 6
      this.group.add(mesh)
      this.chevrons.push({
        mesh,
        material,
        curve,
        offset: i / seg.count,
        colorMode: seg.colorMode,
        branch: seg.branch,
      })
    }
  }

  /**
   * 计算当前帧的风机速度、支路增益与冷热强度。
   * @param deltaS 帧间隔秒数
   * @param readVar 变量读取函数
   * @param worldScale 世界缩放系数
   * @param motionScale 动效速率系数
   */
  private computeFrameState(
    deltaS: number,
    readVar: (key: string) => number,
    worldScale: number,
    motionScale: number,
  ): AirflowFrameState {
    const supplySpeed = readNorm(
      readVar,
      this.spec.speedVar,
      this.spec.speedMax,
    )
    const retKey = this.spec.returnSpeedVar
    const returnSpeed = retKey
      ? readNorm(readVar, retKey, this.spec.speedMax)
      : supplySpeed
    const freshVal = readDamper(
      readVar,
      this.spec.freshDamperVar,
      this.spec.damperVar,
      0,
    )
    const retVal = readDamper(readVar, this.spec.returnDamperVar, '', 1)
    const exhVal = readDamper(readVar, this.spec.exhaustDamperVar, '', 0)
    const intakeFactor = Math.max(0.25, Math.min(1, freshVal + retVal))
    const coolMain = readNorm(readVar, this.spec.coolVar)
    const coolSec = readNorm(readVar, this.spec.coolSecondaryVar)
    return {
      deltaS,
      worldScale,
      motionScale,
      supplySpeed,
      returnSpeed,
      mainGain: supplySpeed > 0.02 ? supplySpeed * intakeFactor : 0,
      freshGain: gateGain(supplySpeed, freshVal),
      exhaustGain: gateGain(returnSpeed, exhVal),
      returnGain: gateGain(returnSpeed, retVal),
      cool: Math.min(1, coolMain + coolSec),
      heat: Math.min(1, readNorm(readVar, this.spec.heatVar)),
    }
  }

  /**
   * 按当前帧参数推进气流动画状态。
   * @param deltaS 帧间隔秒数
   * @param readVar 变量读取函数
   * @param worldScale 世界缩放系数
   * @param motionScale 动效速率系数
   */
  update(
    deltaS: number,
    readVar: (key: string) => number,
    worldScale: number,
    motionScale: number,
  ): void {
    const st = this.computeFrameState(deltaS, readVar, worldScale, motionScale)
    this.supplyPhase += deltaS * (0.25 + st.mainGain * 0.85) * motionScale
    this.returnPhase +=
      deltaS *
      (0.25 + Math.max(st.returnGain, st.exhaustGain) * 0.85) *
      motionScale
    this.updateRibbons(st)
    this.updateParticles(st)
    this.updateChevrons(st)
  }

  /**
   * 获取指定支路在当前帧的流动增益。
   * @param branch 支路类型
   * @param st 当前帧状态
   */
  private branchGain(
    branch: AirflowStreamlineSpec['branch'],
    st: AirflowFrameState,
  ): number {
    if (branch === 'fresh') return st.freshGain
    if (branch === 'exhaust') return st.exhaustGain
    return st.mainGain
  }

  /**
   * 更新所有气流丝带的显隐、速度与变色状态。
   * @param st 当前帧状态
   */
  private updateRibbons(st: AirflowFrameState): void {
    for (const r of this.ribbons) {
      const gain = this.branchGain(r.branch, st)
      const active = gain > 0.02
      r.mesh.visible = active
      if (!active) continue
      const isExhaust = r.branch === 'exhaust'
      const speed = isExhaust ? st.returnSpeed : st.supplySpeed
      r.uniforms.uTime.value = isExhaust ? this.returnPhase : this.supplyPhase
      r.uniforms.uSpeed.value = (0.35 + speed * 0.75) * r.speedMul
      r.uniforms.uOpacity.value = 0.16 + 0.34 * Math.min(1, gain)
      r.uniforms.uCool.value = st.cool
      r.uniforms.uHeat.value = st.heat
    }
  }

  /**
   * 批量更新所有气流粒子的位置、颜色与可见性。
   * @param st 当前帧状态
   */
  private updateParticles(st: AirflowFrameState): void {
    const pos = this.positions
    const col = this.colors
    const geo = this.particleGeo
    const uni = this.particleUniforms
    if (pos === null || col === null || geo === null || uni === null) return
    const anyActive = st.mainGain > 0.02 || st.exhaustGain > 0.02
    uni.uWorldScale.value = Math.max(0.01, st.worldScale)
    uni.uOpacity.value = anyActive
      ? 0.35 + 0.58 * Math.min(1, Math.max(st.mainGain, st.exhaustGain))
      : 0
    for (let i = 0; i < this.tracks.length; i++) {
      this.stepParticle(i, pos, col, st)
    }
    const posAttr = geo.getAttribute('position')
    const colAttr = geo.getAttribute('aColor')
    if (posAttr instanceof THREE.BufferAttribute) posAttr.needsUpdate = true
    if (colAttr instanceof THREE.BufferAttribute) colAttr.needsUpdate = true
  }

  /**
   * 推进单个粒子的轨迹位置与旋涡偏移。
   * @param index 粒子索引
   * @param pos 粒子位置数组
   * @param col 粒子颜色数组
   * @param st 当前帧状态
   */
  private stepParticle(
    index: number,
    pos: Float32Array,
    col: Float32Array,
    st: AirflowFrameState,
  ): void {
    const tr = this.tracks[index]
    if (tr === undefined) return
    const gain = this.branchGain(tr.branch, st)
    const speedRatio = tr.branch === 'exhaust' ? st.returnSpeed : st.supplySpeed
    tr.t =
      (tr.t + st.deltaS * tr.speed * (0.2 + gain * st.motionScale * 1.45)) % 1
    const o = index * 3
    if (gain <= 0.02) {
      pos[o] = 0
      pos[o + 1] = -9999
      pos[o + 2] = 0
      return
    }
    const curve = this.curves[tr.curveIdx]
    if (curve === undefined) return
    curve.getPoint(tr.t, this.tmpPos)
    const x = this.tmpPos.x
    let y = this.tmpPos.y + tr.jitterY
    let z = this.tmpPos.z + tr.jitterZ
    for (const swirl of this.spec.swirlZones) {
      if (x < swirl.xMin || x > swirl.xMax) continue
      const localSpeed = x < 0 ? st.returnSpeed : speedRatio
      tr.swirlAngle += st.deltaS * (4.5 + localSpeed * 9.5) * st.motionScale
      const span = Math.max(0.1, swirl.xMax - swirl.xMin)
      const factor =
        Math.sin(((x - swirl.xMin) / span) * Math.PI) * swirl.strength
      y += Math.sin(tr.swirlAngle) * swirl.radius * 0.25 * factor
      z += Math.cos(tr.swirlAngle) * swirl.radius * 0.22 * factor
    }
    pos[o] = x
    pos[o + 1] = y
    pos[o + 2] = z
    this.colorAtX(x, st.cool, st.heat, this.tmpCol)
    col[o] = this.tmpCol.r
    col[o + 1] = this.tmpCol.g
    col[o + 2] = this.tmpCol.b
  }

  /**
   * 根据水平位置与冷热强度计算气流颜色。
   * @param x 局部 X 坐标
   * @param cool 制冷强度
   * @param heat 制热强度
   * @param out 输出颜色对象
   */
  private colorAtX(
    x: number,
    cool: number,
    heat: number,
    out: THREE.Color,
  ): void {
    out.copy(this.intakeCol)
    const coolPass = THREE.MathUtils.smoothstep(
      x,
      this.spec.coolZoneX - 0.55,
      this.spec.coolZoneX + 0.55,
    )
    const heatPass = THREE.MathUtils.smoothstep(
      x,
      this.spec.heatZoneX - 0.55,
      this.spec.heatZoneX + 0.55,
    )
    if (cool > 0.01) out.lerp(this.coolCol, coolPass * cool)
    if (heat > 0.01) out.lerp(this.heatCol, heatPass * heat)
    if (cool <= 0.01 && heat <= 0.01) out.lerp(this.neutralCol, coolPass * 0.85)
  }

  /**
   * 获取指定方向箭头支路的增益与当前相位。
   * @param branch 支路类型
   * @param st 当前帧状态
   */
  private chevronState(
    branch: AirflowChevronSegmentSpec['branch'],
    st: AirflowFrameState,
  ): { gain: number; phase: number } {
    if (branch === 'fresh')
      return { gain: st.freshGain, phase: this.supplyPhase }
    if (branch === 'exhaust')
      return { gain: st.exhaustGain, phase: this.returnPhase }
    if (branch === 'return')
      return {
        gain: st.returnGain,
        phase:
          this.spec.returnSpeedVar !== '' ? this.returnPhase : this.supplyPhase,
      }
    return { gain: st.mainGain, phase: this.supplyPhase }
  }

  /**
   * 更新所有流动方向箭头的位置、朝向与透明度。
   * @param st 当前帧状态
   */
  private updateChevrons(st: AirflowFrameState): void {
    for (const c of this.chevrons) {
      const { gain, phase } = this.chevronState(c.branch, st)
      const active = gain > 0.02
      c.mesh.visible = active
      if (!active) continue
      const u = (phase * 0.55 + c.offset) % 1
      c.curve.getPoint(u, this.tmpPos)
      c.curve.getTangent(u, this.tmpTan)
      c.mesh.position.copy(this.tmpPos)
      const angle = Math.atan2(this.tmpTan.y, this.tmpTan.x)
      c.mesh.rotation.set(0, 0, angle)
      if (Math.abs(this.tmpTan.z) > 0.5)
        c.mesh.lookAt(this.tmpPos.clone().add(UP))
      this.colorAtX(this.tmpPos.x, st.cool, st.heat, this.tmpCol)
      c.material.color.copy(this.tmpCol)
      const edge = Math.sin(u * Math.PI)
      c.material.opacity = edge * (0.35 + 0.55 * Math.min(1, gain))
    }
  }

  /** 销毁图层资源并从父节点移除。 */
  dispose(): void {
    this.group.removeFromParent()
    for (const r of this.ribbons) {
      r.geometry.dispose()
      r.material.dispose()
    }
    this.ribbons.length = 0
    this.particleGeo?.dispose()
    this.particleMat?.dispose()
    for (const c of this.chevrons) c.material.dispose()
    this.chevrons.length = 0
    this.chevronGeo.dispose()
    this.chevronTex.dispose()
  }
}
