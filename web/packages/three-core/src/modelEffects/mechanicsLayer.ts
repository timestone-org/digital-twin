/** @fileoverview 机械与状态信标图层，驱动转动部件、微振、叶轮、皮带脉冲、雷达环、信标塔与指示光晕。 */
import * as THREE from 'three'

import { createGlowSpriteTexture } from './textures'
import type { ModelThemeController } from './themeController'
import type {
  MechanicsBeaconSpec,
  MechanicsBeltSpec,
  MechanicsEdgeLedSpec,
  MechanicsImpellerSpec,
  MechanicsIndicatorHaloSpec,
  MechanicsLayerSpec,
  MechanicsRadarCollarSpec,
  MechanicsRotorSpec,
  MechanicsVibratorSpec,
} from './schema'

// 脉冲光带顶点着色器
const PULSE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

// 脉冲光带片元着色器
const PULSE_FRAG = /* glsl */ `
uniform float uTime;
uniform float uOpacity;
uniform vec3 uColor;
varying vec2 vUv;
void main() {
  float seg = fract(vUv.x * 5.0 - uTime);
  float glow = smoothstep(0.0, 0.25, seg) * smoothstep(0.75, 0.3, seg);
  gl_FragColor = vec4(uColor * (0.5 + 1.2 * glow), (0.12 + 0.88 * glow) * uOpacity);
}
`

/** 旋转节点运行时记录。 */
interface RotorRuntime {
  spec: MechanicsRotorSpec
  node: THREE.Object3D
  baseRotation: THREE.Euler
}

/** 振动节点运行时记录。 */
interface VibratorRuntime {
  spec: MechanicsVibratorSpec
  node: THREE.Object3D
  basePos: THREE.Vector3
}

/** 离心叶轮运行时记录。 */
interface ImpellerRuntime {
  spec: MechanicsImpellerSpec
  group: THREE.Group
  geometries: THREE.BufferGeometry[]
  materials: THREE.Material[]
}

/** 传动皮带脉冲运行时记录。 */
interface BeltRuntime {
  spec: MechanicsBeltSpec
  geometries: THREE.TubeGeometry[]
  material: THREE.ShaderMaterial
  uniforms: { uTime: { value: number }; uOpacity: { value: number } }
}

/** 雷达状态环运行时记录。 */
interface RadarCollarRuntime {
  spec: MechanicsRadarCollarSpec
  group: THREE.Group
  outerRing: THREE.Mesh
  innerRing: THREE.Mesh
  outerMat: THREE.MeshBasicMaterial
  innerMat: THREE.MeshBasicMaterial
  geometries: THREE.BufferGeometry[]
}

/** 顶部三色信标塔运行时记录。 */
interface BeaconRuntime {
  spec: MechanicsBeaconSpec
  tierMats: [
    THREE.MeshStandardMaterial,
    THREE.MeshStandardMaterial,
    THREE.MeshStandardMaterial,
  ]
  halo: THREE.Sprite
  haloMat: THREE.SpriteMaterial
  light: THREE.PointLight
  geometries: THREE.BufferGeometry[]
  extraMats: THREE.Material[]
}

/** 机箱边缘流水灯运行时记录。 */
interface EdgeLedRuntime {
  spec: MechanicsEdgeLedSpec
  geometries: THREE.TubeGeometry[]
  material: THREE.ShaderMaterial
  uniforms: {
    uTime: { value: number }
    uOpacity: { value: number }
    uColor: { value: THREE.Color }
  }
}

/** 指示光晕运行时记录。 */
interface HaloRuntime {
  spec: MechanicsIndicatorHaloSpec
  sprite: THREE.Sprite
  material: THREE.SpriteMaterial
}

/**
 * 在节点子树中按名称查找首个匹配对象。
 * @param root 搜索根节点
 * @param name 目标节点名称
 */
function findNode(root: THREE.Object3D, name: string): THREE.Object3D | null {
  let found: THREE.Object3D | null = null
  root.traverse((obj) => {
    if (found === null && obj.name === name) found = obj
  })
  return found
}

/**
 * 判断故障变量是否处于激活状态。
 * @param readVar 变量读取函数
 * @param faultVar 故障变量键名
 */
function isFaultActive(
  readVar: (key: string) => number,
  faultVar: string,
): boolean {
  return faultVar !== '' && readVar(faultVar) > 0.5
}

/**
 * 判断主备速度变量是否指示设备运行中。
 * @param readVar 变量读取函数
 * @param speedVar 主速度变量键名
 * @param secondarySpeedVar 备用速度变量键名
 */
function isRunningActive(
  readVar: (key: string) => number,
  speedVar: string,
  secondarySpeedVar: string,
): boolean {
  if (readVar(speedVar) > 1) return true
  return secondarySpeedVar !== '' && readVar(secondarySpeedVar) > 1
}

/**
 * 根据冷热与加湿变量状态选择运行态边灯颜色。
 * @param cool 制冷值
 * @param heat 制热值
 * @param steam 蒸汽加湿值
 * @param mist 喷雾加湿值
 */
function runningEdgeColor(
  cool: number,
  heat: number,
  steam: number,
  mist: number,
): string {
  if (cool > 5 && heat > 5) return '#2ef2d4'
  if (heat > 5) return '#ff781a'
  if (cool > 5) return '#00e5ff'
  return steam > 5 || mist > 5 ? '#38f2d4' : '#00ffaa'
}

/** 渲染机械传动、雷达环、信标塔、边灯与指示光晕，并在卸载时复原节点变换。 */
export class MechanicsLayer {
  readonly group = new THREE.Group()
  private readonly glowTex: THREE.Texture
  private readonly rotors: RotorRuntime[] = []
  private readonly vibrators: VibratorRuntime[] = []
  private readonly impellers: ImpellerRuntime[] = []
  private readonly belts: BeltRuntime[] = []
  private readonly radarCollars: RadarCollarRuntime[] = []
  private beacon: BeaconRuntime | null = null
  private edgeLeds: EdgeLedRuntime | null = null
  private readonly halos: HaloRuntime[] = []
  private readonly colorTmp = new THREE.Color()

  /**
   * 绑定模型目标节点并构建机械与信标视觉元素。
   * @param spec 机械图层配置
   * @param modelRoot 模型根节点
   * @param theme 主题控制器
   * @param coordScale 坐标缩放系数
   */
  constructor(
    spec: MechanicsLayerSpec,
    modelRoot: THREE.Object3D,
    private readonly theme: ModelThemeController,
    private readonly coordScale = 1,
  ) {
    this.group.name = `effect-layer-${spec.key}`
    this.glowTex = createGlowSpriteTexture()
    this.bindTargets(spec, modelRoot)
    this.buildVisuals(spec)
  }

  /**
   * 绑定模型中需要旋转与微振的目标节点。
   * @param spec 机械图层配置
   * @param root 模型根节点
   */
  private bindTargets(spec: MechanicsLayerSpec, root: THREE.Object3D): void {
    for (const r of spec.rotors) {
      const node = findNode(root, r.nodeName)
      if (node !== null)
        this.rotors.push({ spec: r, node, baseRotation: node.rotation.clone() })
    }
    for (const v of spec.vibrators) {
      const node = findNode(root, v.nodeName)
      if (node !== null)
        this.vibrators.push({ spec: v, node, basePos: node.position.clone() })
    }
  }

  /**
   * 创建图层配置声明的全部机械与状态视觉元素。
   * @param spec 机械图层配置
   */
  private buildVisuals(spec: MechanicsLayerSpec): void {
    for (const imp of spec.impellers)
      this.impellers.push(this.buildImpeller(imp))
    for (const b of spec.belts) this.belts.push(this.buildBelt(b))
    for (const c of spec.radarCollars)
      this.radarCollars.push(this.buildCollar(c))
    if (spec.beaconTower !== null)
      this.beacon = this.buildBeacon(spec.beaconTower)
    if (spec.edgeLeds !== null)
      this.edgeLeds = this.buildEdgeLeds(spec.edgeLeds)
    for (const h of spec.indicatorHalos) this.halos.push(this.buildHalo(h))
  }

  /**
   * 构建单个离心叶轮视觉组件。
   * @param spec 叶轮配置
   */
  private buildImpeller(spec: MechanicsImpellerSpec): ImpellerRuntime {
    const group = new THREE.Group()
    group.position.set(...spec.center)
    const geometries: THREE.BufferGeometry[] = []
    const materials: THREE.Material[] = []

    const hubGeo = new THREE.CylinderGeometry(
      spec.radius * 0.24,
      spec.radius * 0.24,
      spec.radius * 0.28,
      16,
    )
    hubGeo.rotateX(Math.PI / 2)
    const hubMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.hubColor),
      metalness: 0.85,
      roughness: 0.24,
    })
    geometries.push(hubGeo)
    materials.push(hubMat)
    group.add(new THREE.Mesh(hubGeo, hubMat))

    const bladeGeo = new THREE.BoxGeometry(
      spec.radius * 0.72,
      spec.radius * 0.14,
      spec.radius * 0.2,
    )
    const bladeMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.color),
      emissive: new THREE.Color(spec.color),
      emissiveIntensity: 0.65,
      metalness: 0.75,
      roughness: 0.22,
    })
    geometries.push(bladeGeo)
    materials.push(bladeMat)
    for (let i = 0; i < spec.bladeCount; i++) {
      const ang = (i / spec.bladeCount) * Math.PI * 2
      const blade = new THREE.Mesh(bladeGeo, bladeMat)
      blade.position.set(
        Math.cos(ang) * spec.radius * 0.52,
        Math.sin(ang) * spec.radius * 0.52,
        0,
      )
      blade.rotation.z = ang + 0.35
      group.add(blade)
    }
    this.group.add(group)
    return { spec, group, geometries, materials }
  }

  /**
   * 构建单个传动皮带脉冲视觉组件。
   * @param spec 皮带配置
   */
  private buildBelt(spec: MechanicsBeltSpec): BeltRuntime {
    const uniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0.85 },
      uColor: { value: new THREE.Color(spec.color) },
    }
    const material = new THREE.ShaderMaterial({
      vertexShader: PULSE_VERT,
      fragmentShader: PULSE_FRAG,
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
      const geo = new THREE.TubeGeometry(curve, 32, spec.radius, 6, false)
      geometries.push(geo)
      const mesh = new THREE.Mesh(geo, material)
      mesh.renderOrder = 5
      this.group.add(mesh)
    }
    return { spec, geometries, material, uniforms }
  }

  /**
   * 创建用于雷达环的叠加透明基础材质。
   * @param hex 十六进制颜色值
   * @param opacity 初始透明度
   */
  private makeAdditiveRingMat(
    hex: string,
    opacity: number,
  ): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({
      color: new THREE.Color(hex),
      transparent: true,
      opacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  }

  /**
   * 构建单个雷达状态环组件。
   * @param spec 雷达环配置
   */
  private buildCollar(spec: MechanicsRadarCollarSpec): RadarCollarRuntime {
    const group = new THREE.Group()
    group.position.set(...spec.center)
    const outerGeo = new THREE.RingGeometry(
      spec.radius * 0.96,
      spec.radius * 1.12,
      36,
      1,
      0,
      Math.PI * 1.45,
    )
    const innerGeo = new THREE.RingGeometry(
      spec.radius * 0.72,
      spec.radius * 0.82,
      24,
      1,
      0,
      Math.PI * 1.1,
    )
    const outerMat = this.makeAdditiveRingMat(spec.normalColor, 0.78)
    const innerMat = this.makeAdditiveRingMat(spec.normalColor, 0.55)
    const outerRing = new THREE.Mesh(outerGeo, outerMat)
    const innerRing = new THREE.Mesh(innerGeo, innerMat)
    outerRing.renderOrder = 6
    innerRing.renderOrder = 6
    group.add(outerRing, innerRing)
    this.group.add(group)
    return {
      spec,
      group,
      outerRing,
      innerRing,
      outerMat,
      innerMat,
      geometries: [outerGeo, innerGeo],
    }
  }

  /**
   * 创建信标塔单层灯罩材质。
   * @param hex 十六进制颜色值
   */
  private makeTierMaterial(hex: string): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color(hex),
      emissive: new THREE.Color(hex),
      emissiveIntensity: 0.12,
      roughness: 0.18,
      metalness: 0.25,
    })
  }

  /**
   * 构建信标塔顶部光晕与点光源组件。
   * @param spec 信标塔配置
   */
  private buildBeaconTop(spec: MechanicsBeaconSpec): {
    halo: THREE.Sprite
    haloMat: THREE.SpriteMaterial
    light: THREE.PointLight
  } {
    const haloMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: new THREE.Color(spec.runColor),
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    const halo = new THREE.Sprite(haloMat)
    halo.position.y = spec.height * 0.65
    halo.scale.setScalar(spec.radius * 9.5)
    const light = new THREE.PointLight(
      new THREE.Color(spec.runColor),
      1.6,
      3.2,
      2,
    )
    light.position.y = spec.height * 0.72
    return { halo, haloMat, light }
  }

  /**
   * 构建三色状态信标塔视觉组件。
   * @param spec 信标塔配置
   */
  private buildBeacon(spec: MechanicsBeaconSpec): BeaconRuntime {
    const root = new THREE.Group()
    root.position.set(...spec.position)
    const poleGeo = new THREE.CylinderGeometry(
      spec.radius * 0.45,
      spec.radius * 0.65,
      spec.height * 0.36,
      12,
    )
    const poleMat = new THREE.MeshStandardMaterial({
      color: '#2c3e50',
      metalness: 0.85,
      roughness: 0.28,
    })
    const pole = new THREE.Mesh(poleGeo, poleMat)
    pole.position.y = spec.height * 0.18
    const tierH = spec.height * 0.21
    const tierGeo = new THREE.CylinderGeometry(
      spec.radius,
      spec.radius,
      tierH,
      16,
    )
    const tierMats: [
      THREE.MeshStandardMaterial,
      THREE.MeshStandardMaterial,
      THREE.MeshStandardMaterial,
    ] = [
      this.makeTierMaterial(spec.runColor),
      this.makeTierMaterial(spec.standbyColor),
      this.makeTierMaterial(spec.faultColor),
    ]
    tierMats.forEach((mat, idx) => {
      const mesh = new THREE.Mesh(tierGeo, mat)
      mesh.position.y = spec.height * 0.38 + idx * (tierH * 1.06)
      root.add(mesh)
    })
    const { halo, haloMat, light } = this.buildBeaconTop(spec)
    root.add(pole, halo, light)
    this.group.add(root)
    return {
      spec,
      tierMats,
      halo,
      haloMat,
      light,
      geometries: [poleGeo, tierGeo],
      extraMats: [poleMat],
    }
  }

  /**
   * 构建机箱前沿流水灯带组件。
   * @param spec 边灯配置
   */
  private buildEdgeLeds(spec: MechanicsEdgeLedSpec): EdgeLedRuntime {
    const uniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0.75 },
      uColor: { value: new THREE.Color('#00d8ff') },
    }
    const material = new THREE.ShaderMaterial({
      vertexShader: PULSE_VERT,
      fragmentShader: PULSE_FRAG,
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
      const geo = new THREE.TubeGeometry(curve, 48, spec.radius, 6, false)
      geometries.push(geo)
      const mesh = new THREE.Mesh(geo, material)
      mesh.renderOrder = 5
      this.group.add(mesh)
    }
    return { spec, geometries, material, uniforms }
  }

  /**
   * 构建单个状态指示光晕组件。
   * @param spec 光晕配置
   */
  private buildHalo(spec: MechanicsIndicatorHaloSpec): HaloRuntime {
    const material = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: new THREE.Color(spec.color),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    const sprite = new THREE.Sprite(material)
    sprite.position.set(...spec.position)
    sprite.scale.setScalar(spec.size)
    sprite.renderOrder = 6
    this.group.add(sprite)
    return { spec, sprite, material }
  }

  /**
   * 按当前帧状态驱动机械运动、信标塔、边灯与指示光晕。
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
    const safeScale = Math.max(0.01, worldScale)
    this.updateRotorsAndVibrators(deltaS, elapsedS, readVar, motionScale)
    this.updateImpellersAndBelts(deltaS, elapsedS, readVar, motionScale)
    this.updateCollarsAndBeacon(
      deltaS,
      elapsedS,
      readVar,
      safeScale,
      motionScale,
    )
    this.updateEdgeLedsAndHalos(elapsedS, readVar, motionScale)
  }

  /**
   * 更新旋转节点与微振节点的姿态。
   * @param deltaS 帧间隔秒数
   * @param elapsedS 累计运行秒数
   * @param readVar 变量读取函数
   * @param motionScale 动效速率系数
   */
  private updateRotorsAndVibrators(
    deltaS: number,
    elapsedS: number,
    readVar: (key: string) => number,
    motionScale: number,
  ): void {
    for (const r of this.rotors) {
      const ratio = Math.min(
        1.6,
        Math.max(0, readVar(r.spec.speedVar) / r.spec.speedMax),
      )
      const radPerS =
        ((r.spec.rpmAtMax * Math.PI * 2) / 60) *
        ratio *
        r.spec.direction *
        motionScale
      r.node.rotation[r.spec.axis] += radPerS * deltaS
    }
    for (const v of this.vibrators) {
      const ratio = Math.min(
        1.5,
        Math.max(0, readVar(v.spec.speedVar) / v.spec.speedMax),
      )
      const amp = v.spec.amplitude * this.coordScale * ratio * motionScale
      v.node.position.set(
        v.basePos.x + Math.sin(elapsedS * 68) * amp,
        v.basePos.y + Math.cos(elapsedS * 54) * amp * 0.7,
        v.basePos.z,
      )
    }
  }

  /**
   * 更新离心叶轮转速与皮带脉冲动画。
   * @param deltaS 帧间隔秒数
   * @param elapsedS 累计运行秒数
   * @param readVar 变量读取函数
   * @param motionScale 动效速率系数
   */
  private updateImpellersAndBelts(
    deltaS: number,
    elapsedS: number,
    readVar: (key: string) => number,
    motionScale: number,
  ): void {
    for (const imp of this.impellers) {
      const ratio = Math.min(
        1.6,
        Math.max(0, readVar(imp.spec.speedVar) / imp.spec.speedMax),
      )
      imp.group.rotation.z -= deltaS * ratio * 18.0 * motionScale
    }
    for (const b of this.belts) {
      const ratio = Math.min(
        1.6,
        Math.max(0, readVar(b.spec.speedVar) / b.spec.speedMax),
      )
      b.uniforms.uTime.value = elapsedS * (1.2 + ratio * 4.2) * motionScale
      b.uniforms.uOpacity.value =
        ratio > 0.02 ? 0.25 + 0.7 * Math.min(1, ratio) : 0.06
    }
  }

  /**
   * 根据故障与运行状态从调色板选取对应颜色。
   * @param fault 是否处于故障态
   * @param running 是否处于运行态
   * @param palette 状态配色表
   */
  private pickStatusColor(
    fault: boolean,
    running: boolean,
    palette: { fault: string; run: string; standby: string },
  ): string {
    if (fault) return palette.fault
    return running ? palette.run : palette.standby
  }

  /**
   * 同步关联叶片材质的颜色与自发光强度。
   * @param name 材质名称
   * @param hex 目标颜色值
   * @param running 是否处于运行态
   */
  private updateBladeMaterial(
    name: string,
    hex: string,
    running: boolean,
  ): void {
    if (name === '') return
    this.colorTmp.set(hex)
    for (const mat of this.theme.materialsNamed(name)) {
      mat.color.copy(this.colorTmp)
      mat.emissive.copy(this.colorTmp)
      mat.emissiveIntensity = running ? 1.55 : 0.95
    }
  }

  /**
   * 更新所有雷达状态环与信标塔表现。
   * @param deltaS 帧间隔秒数
   * @param elapsedS 累计运行秒数
   * @param readVar 变量读取函数
   * @param worldScale 世界缩放系数
   * @param motionScale 动效速率系数
   */
  private updateCollarsAndBeacon(
    deltaS: number,
    elapsedS: number,
    readVar: (key: string) => number,
    worldScale: number,
    motionScale: number,
  ): void {
    for (const c of this.radarCollars) {
      const fault = isFaultActive(readVar, c.spec.faultVar)
      const running = readVar(c.spec.speedVar) > 1
      const hex = this.pickStatusColor(fault, running, {
        fault: c.spec.faultColor,
        run: c.spec.normalColor,
        standby: c.spec.standbyColor,
      })
      c.outerMat.color.set(hex)
      c.innerMat.color.set(hex)
      const blink = fault ? (Math.sin(elapsedS * 12) > 0 ? 0.95 : 0.15) : 0.75
      c.outerMat.opacity = blink
      c.innerMat.opacity = blink * 0.7
      const spin = (fault ? 4.5 : running ? 1.8 : 0.45) * motionScale
      c.outerRing.rotation.z -= deltaS * spin
      c.innerRing.rotation.z += deltaS * spin * 1.6
      this.updateBladeMaterial(c.spec.bladeMaterialName, hex, running)
    }
    this.updateBeacon(elapsedS, readVar, worldScale)
  }

  /**
   * 更新三色信标塔的激活层与发光状态。
   * @param elapsedS 累计运行秒数
   * @param readVar 变量读取函数
   * @param worldScale 世界缩放系数
   */
  private updateBeacon(
    elapsedS: number,
    readVar: (key: string) => number,
    worldScale: number,
  ): void {
    const b = this.beacon
    if (b === null) return
    const fault = isFaultActive(readVar, b.spec.faultVar)
    const running = isRunningActive(
      readVar,
      b.spec.speedVar,
      b.spec.secondarySpeedVar,
    )
    const activeTier = fault ? 2 : running ? 0 : 1
    const activeHex = this.pickStatusColor(fault, running, {
      fault: b.spec.faultColor,
      run: b.spec.runColor,
      standby: b.spec.standbyColor,
    })
    const pulse = fault
      ? Math.sin(elapsedS * 14) > 0
        ? 3.2
        : 0.25
      : 1.5 + 0.65 * Math.sin(elapsedS * (running ? 3.2 : 1.6))
    b.tierMats.forEach((mat, idx) => {
      mat.emissiveIntensity = idx === activeTier ? pulse : 0.08
    })
    b.haloMat.color.set(activeHex)
    b.haloMat.opacity = fault
      ? pulse > 1
        ? 0.92
        : 0.12
      : 0.48 + 0.28 * Math.sin(elapsedS * 3)
    b.light.color.set(activeHex)
    b.light.distance = 3.2 * worldScale
    b.light.intensity = pulse * 0.9
  }

  /**
   * 更新边缘流水灯与全部状态指示光晕。
   * @param elapsedS 累计运行秒数
   * @param readVar 变量读取函数
   * @param motionScale 动效速率系数
   */
  private updateEdgeLedsAndHalos(
    elapsedS: number,
    readVar: (key: string) => number,
    motionScale: number,
  ): void {
    this.updateEdgeLeds(elapsedS, readVar, motionScale)
    for (const h of this.halos)
      this.updateSingleHalo(h, elapsedS, readVar, motionScale)
  }

  /**
   * 计算边缘流水灯当前应显示的颜色。
   * @param spec 边灯配置
   * @param readVar 变量读取函数
   * @param running 是否处于运行态
   */
  private edgeLedColor(
    spec: MechanicsEdgeLedSpec,
    readVar: (key: string) => number,
    running: boolean,
  ): string {
    if (isFaultActive(readVar, spec.faultVar)) return '#ff3352'
    if (!running) return '#ff9d2e'
    return runningEdgeColor(
      readVar(spec.coolVar),
      readVar(spec.heatVar),
      spec.steamVar ? readVar(spec.steamVar) : 0,
      spec.mistVar ? readVar(spec.mistVar) : 0,
    )
  }

  /**
   * 更新边缘流水灯的颜色、流速与透明度。
   * @param elapsedS 累计运行秒数
   * @param readVar 变量读取函数
   * @param motionScale 动效速率系数
   */
  private updateEdgeLeds(
    elapsedS: number,
    readVar: (key: string) => number,
    motionScale: number,
  ): void {
    const e = this.edgeLeds
    if (e === null) return
    const fault = isFaultActive(readVar, e.spec.faultVar)
    const running = isRunningActive(
      readVar,
      e.spec.speedVar,
      e.spec.secondarySpeedVar,
    )
    e.uniforms.uColor.value.set(this.edgeLedColor(e.spec, readVar, running))
    e.uniforms.uTime.value =
      elapsedS * (fault ? 4.2 : running ? 1.8 : 0.4) * motionScale
    const faultOpacity = Math.sin(elapsedS * 12) > 0 ? 0.95 : 0.2
    e.uniforms.uOpacity.value = fault ? faultOpacity : running ? 0.78 : 0.28
  }

  /**
   * 更新单个状态指示光晕及关联材质的呼吸闪烁。
   * @param h 光晕运行时记录
   * @param elapsedS 累计运行秒数
   * @param readVar 变量读取函数
   * @param motionScale 动效速率系数
   */
  private updateSingleHalo(
    h: HaloRuntime,
    elapsedS: number,
    readVar: (key: string) => number,
    motionScale: number,
  ): void {
    const active = readVar(h.spec.activeVar) >= h.spec.minThreshold
    const blink = 0.5 + 0.5 * Math.sin(elapsedS * 4.5 * motionScale)
    h.sprite.visible = active
    h.material.opacity = active ? 0.35 + 0.55 * blink : 0
    if (h.spec.materialName === '') return
    this.colorTmp.set(h.spec.color)
    for (const mat of this.theme.materialsNamed(h.spec.materialName)) {
      mat.emissive.copy(this.colorTmp)
      mat.emissiveIntensity = active ? 1.2 + 1.4 * blink : 0.15
    }
  }

  /** 释放信标塔与边缘流水灯占用的资源。 */
  private disposeBeaconAndLeds(): void {
    if (this.beacon !== null) {
      for (const g of this.beacon.geometries) g.dispose()
      for (const m of this.beacon.tierMats) m.dispose()
      for (const m of this.beacon.extraMats) m.dispose()
      this.beacon.haloMat.dispose()
      this.beacon = null
    }
    if (this.edgeLeds !== null) {
      for (const g of this.edgeLeds.geometries) g.dispose()
      this.edgeLeds.material.dispose()
      this.edgeLeds = null
    }
  }

  /** 销毁图层资源并恢复目标节点的初始姿态。 */
  dispose(): void {
    this.group.removeFromParent()
    for (const r of this.rotors) r.node.rotation.copy(r.baseRotation)
    for (const v of this.vibrators) v.node.position.copy(v.basePos)
    for (const imp of this.impellers) {
      imp.geometries.forEach((g) => g.dispose())
      imp.materials.forEach((m) => m.dispose())
    }
    for (const b of this.belts) {
      b.geometries.forEach((g) => g.dispose())
      b.material.dispose()
    }
    for (const c of this.radarCollars) {
      c.geometries.forEach((g) => g.dispose())
      c.outerMat.dispose()
      c.innerMat.dispose()
    }
    this.disposeBeaconAndLeds()
    for (const h of this.halos) h.material.dispose()
    this.glowTex.dispose()
  }
}
