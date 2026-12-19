/**
 * @fileoverview 模型材质主题与外壳 X-Ray 透视控制器；卸载时完整还原原始 PBR 材质，
 * 并通过网格材质协调钩子与 `PartMaterials` 安全共存。
 */
import * as THREE from 'three'

import {
  notifyPartOverlayRestored,
  registerThemeHook,
  unregisterThemeHook,
  type ThemeMaterialHook,
} from '../materialHooks'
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
    'isMeshStandardMaterial' in mat &&
    mat.isMeshStandardMaterial === true
  )
}

function isEffectOverlayNode(obj: THREE.Object3D): boolean {
  return (
    obj.name.startsWith('model-effect-runtime-') ||
    obj.name.startsWith('effect-plugin-') ||
    obj.name.startsWith('effect-xray-wireframe-')
  )
}

function visitModelObjects(
  root: THREE.Object3D,
  visit: (obj: THREE.Object3D) => void,
): void {
  const stack: THREE.Object3D[] = [root]
  while (stack.length > 0) {
    const obj = stack.pop()
    if (obj === undefined) continue
    if (obj !== root && isEffectOverlayNode(obj)) continue
    visit(obj)
    for (let i = obj.children.length - 1; i >= 0; i -= 1) {
      const child = obj.children[i]
      if (child !== undefined) stack.push(child)
    }
  }
}

function isMesh(obj: THREE.Object3D): obj is THREE.Mesh {
  return obj instanceof THREE.Mesh
}

function materialsOf(obj: THREE.Object3D): THREE.MeshStandardMaterial[] {
  if (!isMesh(obj)) return []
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

function createWireframeMaterial(
  spec: EffectXraySpec,
): THREE.LineBasicMaterial {
  return new THREE.LineBasicMaterial({
    color: new THREE.Color(spec.wireframeColor),
    transparent: true,
    opacity: spec.wireframeOpacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
}

/** 管理 GLB 材质主题覆盖、拉丝微纹理与 X-Ray 蓝图线框。 */
export class ModelThemeController {
  private readonly originals = new Map<
    THREE.MeshStandardMaterial,
    MaterialSnapshot
  >()
  private readonly byName = new Map<string, THREE.MeshStandardMaterial[]>()
  private readonly shellMaterials = new Set<THREE.MeshStandardMaterial>()
  private readonly shellMeshes = new Set<THREE.Mesh>()
  private readonly hookedMeshes = new Set<THREE.Mesh>()
  private readonly temporarilyRestored = new Set<THREE.MeshStandardMaterial>()
  private readonly wireframes: THREE.LineSegments[] = []
  private wireframeMaterial: THREE.LineBasicMaterial | null
  private readonly brushedTexture: THREE.Texture
  private xraySpec: EffectXraySpec | null
  private xrayActive = false
  private activeThemeKey: string | null = null
  private activeThemeSpec: EffectThemeSpec | null = null
  private readonly materialHook: ThemeMaterialHook

  constructor(
    private readonly modelRoot: THREE.Object3D,
    private readonly themes: readonly EffectThemeSpec[],
    xraySpec: EffectXraySpec | null,
  ) {
    this.xraySpec = xraySpec
    this.brushedTexture = createBrushedMetalTexture()
    this.wireframeMaterial =
      xraySpec === null ? null : createWireframeMaterial(xraySpec)
    this.materialHook = {
      beforeReplace: (mesh) => this.handleBeforeMaterialReplace(mesh),
      afterReplace: (mesh) => this.handleAfterMaterialReplace(mesh),
      afterStyleApply: (mesh, hasColorOverride) =>
        this.handleAfterStyleApply(mesh, hasColorOverride),
    }
    this.indexMaterials()
    if (xraySpec !== null) this.buildXrayWireframes(xraySpec)
  }

  private trackMeshMaterial(
    mesh: THREE.Mesh,
    mat: THREE.MeshStandardMaterial,
  ): void {
    if (!this.originals.has(mat)) this.originals.set(mat, snapshotOf(mat))
    const key = mat.name.trim()
    if (key !== '') {
      const bucket = this.byName.get(key)
      if (bucket === undefined) this.byName.set(key, [mat])
      else if (!bucket.includes(mat)) bucket.push(mat)
    }
    if (this.shellMeshes.has(mesh)) this.shellMaterials.add(mat)
  }

  private indexMesh(mesh: THREE.Mesh): void {
    if (!this.hookedMeshes.has(mesh)) {
      this.hookedMeshes.add(mesh)
      registerThemeHook(mesh, this.materialHook)
    }
    for (const mat of materialsOf(mesh)) this.trackMeshMaterial(mesh, mat)
  }

  private indexMaterials(): void {
    visitModelObjects(this.modelRoot, (obj) => {
      if (isMesh(obj)) this.indexMesh(obj)
    })
  }

  private isMaterialSharedOutside(
    targetMesh: THREE.Mesh,
    mat: THREE.MeshStandardMaterial,
  ): boolean {
    for (const other of this.hookedMeshes) {
      if (other !== targetMesh && materialsOf(other).includes(mat)) return true
    }
    return false
  }

  private detachMaterial(mat: THREE.MeshStandardMaterial): void {
    this.originals.delete(mat)
    this.shellMaterials.delete(mat)
    const key = mat.name.trim()
    const bucket = key === '' ? undefined : this.byName.get(key)
    if (bucket === undefined) return
    const next = bucket.filter((item) => item !== mat)
    if (next.length === 0) this.byName.delete(key)
    else this.byName.set(key, next)
  }

  private handleBeforeMaterialReplace(mesh: THREE.Mesh): void {
    for (const mat of materialsOf(mesh)) {
      const snap = this.originals.get(mat)
      if (snap !== undefined) restoreSnapshot(mat, snap)
      if (this.isMaterialSharedOutside(mesh, mat)) {
        this.temporarilyRestored.add(mat)
      } else {
        this.detachMaterial(mat)
      }
    }
  }

  private handleAfterMaterialReplace(mesh: THREE.Mesh): void {
    this.indexMesh(mesh)
    const touched = new Set<THREE.MeshStandardMaterial>([
      ...materialsOf(mesh),
      ...this.temporarilyRestored,
    ])
    this.temporarilyRestored.clear()
    for (const mat of touched) {
      if (this.activeThemeSpec !== null) {
        this.applyThemeToMaterial(mat, this.activeThemeSpec, false)
      }
      if (this.xrayActive && this.shellMaterials.has(mat)) {
        this.applyXrayToMaterial(mat)
      }
    }
  }

  private handleAfterStyleApply(
    mesh: THREE.Mesh,
    hasColorOverride: boolean,
  ): void {
    for (const mat of materialsOf(mesh)) {
      if (this.activeThemeSpec !== null) {
        this.applyThemeToMaterial(mat, this.activeThemeSpec, hasColorOverride)
      }
      if (this.xrayActive && this.shellMaterials.has(mat)) {
        this.applyXrayToMaterial(mat)
      }
    }
  }

  private clearXrayWireframes(): void {
    const prevShellMeshes = [...this.shellMeshes]
    for (const mat of this.shellMaterials) {
      const snap = this.originals.get(mat)
      if (snap !== undefined) {
        mat.transparent = snap.transparent
        mat.opacity = snap.opacity
        mat.depthWrite = snap.depthWrite
        mat.needsUpdate = true
      }
    }
    this.shellMaterials.clear()
    this.shellMeshes.clear()
    for (const lines of this.wireframes) {
      lines.removeFromParent()
      lines.geometry.dispose()
    }
    this.wireframes.length = 0
    this.wireframeMaterial?.dispose()
    this.wireframeMaterial = null
    for (const mesh of prevShellMeshes) notifyPartOverlayRestored(mesh)
  }

  private buildXrayWireframes(spec: EffectXraySpec): void {
    const wireMat = this.wireframeMaterial
    if (wireMat === null) return
    const targetNames = new Set(spec.shellNodeNames)
    visitModelObjects(this.modelRoot, (obj) => {
      if (!targetNames.has(obj.name)) return
      visitModelObjects(obj, (child) => {
        if (!isMesh(child)) return
        this.shellMeshes.add(child)
        this.indexMesh(child)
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

  /** 动态替换外壳 X-Ray 规格（供 v2 内置透视插件共享同一控制器而不覆盖主题）。 */
  setXraySpec(spec: EffectXraySpec | null): void {
    this.clearXrayWireframes()
    this.xraySpec = spec
    if (spec === null) {
      this.xrayActive = false
      return
    }
    this.wireframeMaterial = createWireframeMaterial(spec)
    this.buildXrayWireframes(spec)
    this.applyXrayState()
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

  private applyThemeToMaterial(
    mat: THREE.MeshStandardMaterial,
    theme: EffectThemeSpec,
    skipColorOverride: boolean,
  ): void {
    const name = mat.name.trim()
    if (name === '') return
    if (theme.brushedMetalMaterials.includes(name)) {
      mat.bumpMap = this.brushedTexture
      mat.bumpScale = 0.008
      mat.needsUpdate = true
    }
    const patch = theme.materialOverrides[name]
    if (patch !== undefined) {
      if (skipColorOverride) {
        this.applyMaterialPatch(mat, {
          ...(patch.metalness !== undefined
            ? { metalness: patch.metalness }
            : {}),
          ...(patch.roughness !== undefined
            ? { roughness: patch.roughness }
            : {}),
        })
      } else {
        this.applyMaterialPatch(mat, patch)
      }
    }
  }

  /** 切换材质主题；找不到时回落首个主题或原材质。 */
  applyTheme(themeKey: string): EffectThemeSpec | null {
    this.activeThemeKey = themeKey
    for (const [mat, snap] of this.originals) restoreSnapshot(mat, snap)
    const theme =
      this.themes.find((item) => item.key === themeKey) ??
      this.themes[0] ??
      null
    this.activeThemeSpec = theme
    if (theme === null) {
      for (const mesh of this.hookedMeshes) notifyPartOverlayRestored(mesh)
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

  /** 还原自发光等瞬态调制并重新应用当前主题与 X-Ray 状态。 */
  reapplyCurrentState(): void {
    if (this.activeThemeKey !== null) {
      this.applyTheme(this.activeThemeKey)
      return
    }
    for (const [mat, snap] of this.originals) restoreSnapshot(mat, snap)
    for (const mesh of this.hookedMeshes) notifyPartOverlayRestored(mesh)
    this.applyXrayState()
  }

  /** 开启或关闭外壳 X-Ray 透视与蓝图边线。 */
  setXray(enabled: boolean): void {
    const wasActive = this.xrayActive
    this.xrayActive = enabled && this.xraySpec !== null
    this.applyXrayState()
    if (wasActive && !this.xrayActive) {
      for (const mesh of this.shellMeshes) notifyPartOverlayRestored(mesh)
    }
  }

  private applyXrayToMaterial(mat: THREE.MeshStandardMaterial): void {
    const spec = this.xraySpec
    if (spec === null) return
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

  private applyXrayState(): void {
    if (this.xraySpec === null) return
    for (const mat of this.shellMaterials) this.applyXrayToMaterial(mat)
    for (const lines of this.wireframes) lines.visible = this.xrayActive
  }

  /** 还原所有原始材质并释放拉丝纹理与线框几何。 */
  dispose(): void {
    const meshes = [...this.hookedMeshes]
    for (const mesh of meshes) unregisterThemeHook(mesh, this.materialHook)
    this.hookedMeshes.clear()
    this.shellMeshes.clear()
    this.temporarilyRestored.clear()
    this.activeThemeKey = null
    this.activeThemeSpec = null
    this.xrayActive = false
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
    this.wireframeMaterial = null
    this.brushedTexture.dispose()
    for (const mesh of meshes) notifyPartOverlayRestored(mesh)
  }
}
