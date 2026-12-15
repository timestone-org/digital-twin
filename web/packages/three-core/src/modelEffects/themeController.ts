/**
 * @fileoverview 模型材质主题与外壳 X-Ray 透视控制器；卸载时完整还原原始 PBR 材质。
 */
import * as THREE from 'three'

import { createBrushedMetalTexture } from './textures'
import type { EffectThemeSpec, EffectXraySpec } from './schema'

interface MaterialSnapshot {
  color: THREE.Color
  metalness: number
  roughness: number
  emissive: THREE.Color
  emissiveIntensity: number
  transparent: boolean
  opacity: number
  depthWrite: boolean
  bumpMap: THREE.Texture | null
  bumpScale: number
}

function isStandardMaterial(mat: unknown): mat is THREE.MeshStandardMaterial {
  return (
    mat instanceof THREE.Material &&
    (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial === true
  )
}

function materialsOf(obj: THREE.Object3D): THREE.MeshStandardMaterial[] {
  if (!(obj instanceof THREE.Mesh)) return []
  const raw: unknown = obj.material
  const list: unknown[] = Array.isArray(raw) ? raw : [raw]
  return list.filter(isStandardMaterial)
}

function snapshotOf(mat: THREE.MeshStandardMaterial): MaterialSnapshot {
  return {
    color: mat.color.clone(),
    metalness: mat.metalness,
    roughness: mat.roughness,
    emissive: mat.emissive.clone(),
    emissiveIntensity: mat.emissiveIntensity,
    transparent: mat.transparent,
    opacity: mat.opacity,
    depthWrite: mat.depthWrite,
    bumpMap: mat.bumpMap,
    bumpScale: mat.bumpScale,
  }
}

function restoreSnapshot(
  mat: THREE.MeshStandardMaterial,
  snap: MaterialSnapshot,
): void {
  mat.color.copy(snap.color)
  mat.metalness = snap.metalness
  mat.roughness = snap.roughness
  mat.emissive.copy(snap.emissive)
  mat.emissiveIntensity = snap.emissiveIntensity
  mat.transparent = snap.transparent
  mat.opacity = snap.opacity
  mat.depthWrite = snap.depthWrite
  mat.bumpMap = snap.bumpMap
  mat.bumpScale = snap.bumpScale
  mat.needsUpdate = true
}

/** 管理 GLB 材质主题覆盖、拉丝微纹理与 X-Ray 蓝图线框。 */
export class ModelThemeController {
  private readonly originals = new Map<
    THREE.MeshStandardMaterial,
    MaterialSnapshot
  >()
  private readonly byName = new Map<string, THREE.MeshStandardMaterial[]>()
  private readonly shellMaterials = new Set<THREE.MeshStandardMaterial>()
  private readonly wireframes: THREE.LineSegments[] = []
  private readonly wireframeMaterial: THREE.LineBasicMaterial | null
  private readonly brushedTexture: THREE.Texture
  private xrayActive = false

  constructor(
    private readonly modelRoot: THREE.Object3D,
    private readonly themes: readonly EffectThemeSpec[],
    private readonly xraySpec: EffectXraySpec | null,
  ) {
    this.brushedTexture = createBrushedMetalTexture()
    this.wireframeMaterial =
      xraySpec === null
        ? null
        : new THREE.LineBasicMaterial({
            color: new THREE.Color(xraySpec.wireframeColor),
            transparent: true,
            opacity: xraySpec.wireframeOpacity,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          })
    this.indexMaterials()
    if (xraySpec !== null) this.buildXrayWireframes(xraySpec)
  }

  private indexMaterials(): void {
    this.modelRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return
      for (const mat of materialsOf(obj)) {
        if (!this.originals.has(mat)) {
          this.originals.set(mat, snapshotOf(mat))
        }
        const key = mat.name.trim()
        if (key === '') continue
        const bucket = this.byName.get(key)
        if (bucket === undefined) this.byName.set(key, [mat])
        else if (!bucket.includes(mat)) bucket.push(mat)
      }
    })
  }

  private buildXrayWireframes(spec: EffectXraySpec): void {
    const wireMat = this.wireframeMaterial
    if (wireMat === null) return
    const targetNames = new Set(spec.shellNodeNames)
    this.modelRoot.traverse((obj) => {
      if (!targetNames.has(obj.name)) return
      obj.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return
        for (const mat of materialsOf(child)) this.shellMaterials.add(mat)
        const edges = new THREE.EdgesGeometry(
          child.geometry,
          spec.wireframeThresholdAngle,
        )
        const lines = new THREE.LineSegments(edges, wireMat)
        lines.name = `effect-xray-wireframe-${child.name}`
        lines.visible = false
        lines.renderOrder = 3
        child.add(lines)
        this.wireframes.push(lines)
      })
    })
  }

  /** 按名称查找模型内的标准材质（供热力学/信标动态调制自发光）。 */
  materialsNamed(name: string): readonly THREE.MeshStandardMaterial[] {
    return this.byName.get(name) ?? []
  }

  private applyMaterialPatch(
    mat: THREE.MeshStandardMaterial,
    patch: {
      color?: string
      metalness?: number
      roughness?: number
      emissive?: string
      emissiveIntensity?: number
    },
  ): void {
    if (patch.color !== undefined) mat.color.set(patch.color)
    if (patch.metalness !== undefined) mat.metalness = patch.metalness
    if (patch.roughness !== undefined) mat.roughness = patch.roughness
    if (patch.emissive !== undefined) mat.emissive.set(patch.emissive)
    if (patch.emissiveIntensity !== undefined)
      mat.emissiveIntensity = patch.emissiveIntensity
    mat.needsUpdate = true
  }

  /** 切换材质主题；找不到时回落首个主题或原材质。 */
  applyTheme(themeKey: string): EffectThemeSpec | null {
    for (const [mat, snap] of this.originals) restoreSnapshot(mat, snap)
    const theme =
      this.themes.find((item) => item.key === themeKey) ??
      this.themes[0] ??
      null
    if (theme === null) {
      this.applyXrayState()
      return null
    }
    for (const name of theme.brushedMetalMaterials) {
      for (const mat of this.materialsNamed(name)) {
        mat.bumpMap = this.brushedTexture
        mat.bumpScale = 0.008
        mat.needsUpdate = true
      }
    }
    for (const [name, patch] of Object.entries(theme.materialOverrides)) {
      for (const mat of this.materialsNamed(name)) {
        this.applyMaterialPatch(mat, patch)
      }
    }
    this.applyXrayState()
    return theme
  }

  /** 开启或关闭外壳 X-Ray 透视与蓝图边线。 */
  setXray(enabled: boolean): void {
    this.xrayActive = enabled && this.xraySpec !== null
    this.applyXrayState()
  }

  private applyXrayState(): void {
    const spec = this.xraySpec
    if (spec === null) return
    for (const mat of this.shellMaterials) {
      const snap = this.originals.get(mat)
      if (this.xrayActive) {
        mat.transparent = true
        mat.opacity = spec.shellOpacity
        mat.depthWrite = false
      } else if (snap !== undefined) {
        mat.transparent = snap.transparent
        mat.opacity = snap.opacity
        mat.depthWrite = snap.depthWrite
      }
      mat.needsUpdate = true
    }
    for (const lines of this.wireframes) lines.visible = this.xrayActive
  }

  /** 还原所有原始材质并释放拉丝纹理与线框几何。 */
  dispose(): void {
    for (const [mat, snap] of this.originals) restoreSnapshot(mat, snap)
    this.originals.clear()
    this.byName.clear()
    this.shellMaterials.clear()
    for (const lines of this.wireframes) {
      lines.removeFromParent()
      lines.geometry.dispose()
    }
    this.wireframes.length = 0
    this.wireframeMaterial?.dispose()
    this.brushedTexture.dispose()
  }
}
