/** @fileoverview 全息展示底座图层，渲染网格底座、外框线、扫描环与工况响应地光。 */
import * as THREE from 'three'

import type { EffectFloorPalette, HoloFloorLayerSpec } from './schema'

// 底座顶点着色器
const FLOOR_VERT = /* glsl */ `
varying vec2 vWorldXZ;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldXZ = position.xz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

// 底座片元着色器
const FLOOR_FRAG = /* glsl */ `
uniform float uTime;
uniform float uGridSize;
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform vec3 uRingColor;
uniform vec3 uThermalTint;
uniform float uThermalMix;
uniform float uScanSpeed;
varying vec2 vWorldXZ;

float gridLine(vec2 coord, float spacing, float width) {
  vec2 g = abs(fract(coord / spacing - 0.5) - 0.5) / fwidth(coord / spacing);
  return 1.0 - min(min(g.x, g.y), 1.0) / max(width, 0.001);
}

void main() {
  float dist = length(vWorldXZ);
  float maxR = uGridSize * 0.5;
  float radialFade = smoothstep(maxR, maxR * 0.18, dist);
  if (radialFade <= 0.001) discard;

  float major = clamp(gridLine(vWorldXZ, 2.0, 1.35), 0.0, 1.0);
  float minor = clamp(gridLine(vWorldXZ, 0.5, 1.05), 0.0, 1.0) * 0.35;
  float pulseR = mod(uTime * uScanSpeed, maxR * 0.92);
  float ring = exp(-pow((dist - pulseR) * 2.4, 2.0)) * 0.65;

  vec3 base = mix(uSecondary, uPrimary, major * 0.78 + minor);
  base = mix(base, uThermalTint, uThermalMix * 0.52 * smoothstep(maxR * 0.55, 0.0, dist));
  vec3 col = base + uRingColor * ring;
  float alpha = (major * 0.42 + minor * 0.24 + ring * 0.52) * radialFade;
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.85));
}
`

/** 渲染模型脚下的全息网格、机位外框与工况响应地光。 */
export class HoloFloorLayer {
  readonly group = new THREE.Group()
  private readonly floorGeo: THREE.PlaneGeometry
  private readonly floorMat: THREE.ShaderMaterial
  private readonly frameGeo: THREE.BufferGeometry
  private readonly frameMat: THREE.LineBasicMaterial
  private readonly coolColor = new THREE.Color('#00d8ff')
  private readonly heatColor = new THREE.Color('#ff6b2b')
  private readonly humidColor = new THREE.Color('#38f2d4')
  private readonly ventColor = new THREE.Color('#00ffaa')
  private readonly standbyColor = new THREE.Color('#f59e0b')
  private readonly uniforms: {
    uTime: { value: number }
    uGridSize: { value: number }
    uPrimary: { value: THREE.Color }
    uSecondary: { value: THREE.Color }
    uRingColor: { value: THREE.Color }
    uThermalTint: { value: THREE.Color }
    uThermalMix: { value: number }
    uScanSpeed: { value: number }
  }

  /**
   * 根据底座图层配置创建网格、边界框线与初始视觉状态。
   * @param spec 全息底座图层配置
   */
  constructor(private readonly spec: HoloFloorLayerSpec) {
    this.group.name = `effect-layer-${spec.key}`
    const [cx, cz] = spec.center
    this.floorGeo = new THREE.PlaneGeometry(spec.gridSize, spec.gridSize)
    this.floorGeo.rotateX(-Math.PI / 2)
    this.uniforms = {
      uTime: { value: 0 },
      uGridSize: { value: spec.gridSize },
      uPrimary: { value: new THREE.Color('#00d2ff') },
      uSecondary: { value: new THREE.Color('#122940') },
      uRingColor: { value: new THREE.Color('#00e5ff') },
      uThermalTint: { value: new THREE.Color('#00d8ff') },
      uThermalMix: { value: 0 },
      uScanSpeed: { value: 2.2 },
    }
    this.floorMat = new THREE.ShaderMaterial({
      vertexShader: FLOOR_VERT,
      fragmentShader: FLOOR_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: this.uniforms,
    })
    const floorMesh = new THREE.Mesh(this.floorGeo, this.floorMat)
    floorMesh.position.set(cx, spec.y, cz)
    floorMesh.renderOrder = 1
    this.group.add(floorMesh)

    const hw = spec.width / 2
    const hd = spec.depth / 2
    const fy = spec.y + 0.012
    this.frameGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(cx - hw, fy, cz - hd),
      new THREE.Vector3(cx + hw, fy, cz - hd),
      new THREE.Vector3(cx + hw, fy, cz + hd),
      new THREE.Vector3(cx - hw, fy, cz + hd),
      new THREE.Vector3(cx - hw, fy, cz - hd),
    ])
    this.frameMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#00c8ff'),
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
    })
    this.group.add(new THREE.Line(this.frameGeo, this.frameMat))
  }

  /**
   * 跟随当前视觉主题同步底座色板。
   * @param palette 底座配色方案
   */
  applyPalette(palette: EffectFloorPalette | null): void {
    if (palette === null) return
    this.uniforms.uPrimary.value.set(palette.gridPrimary)
    this.uniforms.uSecondary.value.set(palette.gridSecondary)
    this.uniforms.uRingColor.value.set(palette.ringColor)
    this.frameMat.color.set(palette.frameColor)
  }

  /**
   * 根据运行变量计算当前工况对应的目标地光色与混合权重。
   * @param readVar 变量读取函数
   * @param speed 归一化运行速度
   */
  private resolveTint(
    readVar: (key: string) => number,
    speed: number,
  ): {
    target: THREE.Color
    mix: number
  } {
    if (speed <= 0.04) return { target: this.standbyColor, mix: 0.35 }
    const cool1 = Math.max(0, readVar(this.spec.coolVar) / 100)
    const cool2 =
      this.spec.coolSecondaryVar !== ''
        ? Math.max(0, readVar(this.spec.coolSecondaryVar) / 100)
        : 0
    const cool = Math.min(1, cool1 + cool2 * 0.85)
    const heat = Math.min(1, Math.max(0, readVar(this.spec.heatVar) / 100))
    const steam =
      this.spec.steamVar !== ''
        ? Math.min(1, Math.max(0, readVar(this.spec.steamVar) / 100))
        : 0
    const mist =
      this.spec.mistVar !== ''
        ? Math.min(1, Math.max(0, readVar(this.spec.mistVar) / 100))
        : 0
    if (heat > 0.05 && heat >= cool)
      return { target: this.heatColor, mix: heat }
    if (cool > 0.05) return { target: this.coolColor, mix: cool }
    const humid = Math.max(steam, mist)
    if (humid > 0.05) return { target: this.humidColor, mix: humid * 0.72 }
    return { target: this.ventColor, mix: 0.45 }
  }

  /**
   * 推进扫描环动画并更新工况响应地光颜色。
   * @param elapsedS 累计运行秒数
   * @param readVar 变量读取函数
   * @param motionScale 动效速率系数
   */
  update(
    elapsedS: number,
    readVar: (key: string) => number,
    motionScale: number,
  ): void {
    this.uniforms.uTime.value = elapsedS * motionScale
    const sp1 = Math.max(0, readVar(this.spec.speedVar) / 50)
    const sp2 =
      this.spec.secondarySpeedVar !== ''
        ? Math.max(0, readVar(this.spec.secondarySpeedVar) / 50)
        : 0
    const speed = Math.min(1, Math.max(sp1, sp2))
    this.uniforms.uScanSpeed.value = speed > 0.04 ? 1.4 + speed * 2.2 : 0.7
    const { target, mix } = this.resolveTint(readVar, speed)
    this.uniforms.uThermalMix.value +=
      (mix - this.uniforms.uThermalMix.value) * 0.08
    this.uniforms.uThermalTint.value.lerp(target, 0.08)
  }

  /** 释放底座资源并从父节点移除。 */
  dispose(): void {
    this.group.removeFromParent()
    this.floorGeo.dispose()
    this.floorMat.dispose()
    this.frameGeo.dispose()
    this.frameMat.dispose()
  }
}
