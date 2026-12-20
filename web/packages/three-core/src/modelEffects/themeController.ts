/** @fileoverview 模型材质主题与外壳透视控制器，管理主题切换、透视线框与原始材质还原。 */
import * as THREE from 'three'

import {
  notifyPartOverlayRestored,
  registerThemeHook,
  unregisterThemeHook,
  type ThemeMaterialHook,
} from '../materialHooks'
import { createBrushedMetalTexture } from './textures'
import type { EffectThemeSpec, EffectXraySpec } from './schema'

/** 单个标准材质的原始属性快照。 */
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

/**
 * 判断对象是否为标准金属粗糙度材质。
 * @param mat 待检测材质对象
 */
function isStandardMaterial(mat: unknown): mat is THREE.MeshStandardMaterial {
  return (
    mat instanceof THREE.Material &&
    'isMeshStandardMaterial' in mat &&
    mat.isMeshStandardMaterial === true
  )
}

/**
 * 判断对象是否为特效覆盖层节点。
 * @param obj 待检测对象节点
 */
function isEffectOverlayNode(obj: THREE.Object3D): boolean {
  return (
    obj.name.startsWith('model-effect-runtime-') ||
    obj.name.startsWith('effect-plugin-') ||
    obj.name.startsWith('effect-xray-wireframe-')
  )
}

/**
 * 遍历模型自身子树对象，跳过特效覆盖层。
 * @param root 遍历根节点
 * @param visit 节点访问回调
 */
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

/**
 * 判断对象是否为网格节点。
 * @param obj 待检测对象
 */
function isMesh(obj: THREE.Object3D): obj is THREE.Mesh {
  return obj instanceof THREE.Mesh
}

/**
 * 提取网格对象引用的所有标准材质。
 * @param obj 目标对象节点
 */
function materialsOf(obj: THREE.Object3D): THREE.MeshStandardMaterial[] {
  if (!isMesh(obj)) return []
  const raw: unknown = obj.material
  const list: unknown[] = Array.isArray(raw) ? raw : [raw]
  return list.filter(isStandardMaterial)
}

/**
 * 采集标准材质当前的属性快照。
 * @param mat 目标标准材质
 */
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

/**
 * 将属性快照还原至目标标准材质。
 * @param mat 目标标准材质
 * @param snap 原始属性快照
 */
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

/**
 * 根据透视配置创建边线线框材质。
 * @param spec 外壳透视配置
 */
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

/** 管理模型材质主题覆盖、拉丝纹理与外壳透视线框。 */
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

  /**
   * 索引模型材质并初始化主题协调钩子与可选透视线框。
   * @param modelRoot 模型根节点
   * @param themes 可用主题列表
   * @param xraySpec 初始外壳透视配置
   */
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

  /**
   * 记录网格关联的标准材质快照及名称索引。
   * @param mesh 所属网格对象
   * @param mat 标准材质对象
   */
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

  /**
   * 为单个网格登记材质协调钩子并索引其材质。
   * @param mesh 目标网格对象
   */
  private indexMesh(mesh: THREE.Mesh): void {
    if (!this.hookedMeshes.has(mesh)) {
      this.hookedMeshes.add(mesh)
      registerThemeHook(mesh, this.materialHook)
    }
    for (const mat of materialsOf(mesh)) this.trackMeshMaterial(mesh, mat)
  }

  /** 扫描并索引模型根节点下的所有网格材质。 */
  private indexMaterials(): void {
    visitModelObjects(this.modelRoot, (obj) => {
      if (isMesh(obj)) this.indexMesh(obj)
    })
  }

  /**
   * 判断指定材质是否仍被目标网格以外的其他网格共享引用。
   * @param targetMesh 当前待替换材质的网格
   * @param mat 待检测标准材质
   */
  private isMaterialSharedOutside(
    targetMesh: THREE.Mesh,
    mat: THREE.MeshStandardMaterial,
  ): boolean {
    for (const other of this.hookedMeshes) {
      if (other !== targetMesh && materialsOf(other).includes(mat)) return true
    }
    return false
  }

  /**
   * 从控制器快照与索引中移除指定材质引用。
   * @param mat 待移除标准材质
   */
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

  /**
   * 在网格材质被外部替换前先还原原始属性并更新索引。
   * @param mesh 即将替换材质的网格
   */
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

  /**
   * 在网格材质被外部替换后重新索引并恢复当前主题与透视状态。
   * @param mesh 已完成材质替换的网格
   */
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

  /**
   * 在外部局部样式应用后重新叠加当前主题与透视属性。
   * @param mesh 目标网格对象
   * @param hasColorOverride 是否存在外部颜色覆盖
   */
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

  /** 清除全部透视线框并恢复外壳材质透明度。 */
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

  /**
   * 根据透视配置为外壳网格构建边缘线框。
   * @param spec 外壳透视配置
   */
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

  /**
   * 动态替换外壳透视配置并重建线框。
   * @param spec 新的透视配置，传空时关闭透视
   */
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

  /**
   * 按名称获取模型内已索引的标准材质列表。
   * @param name 材质名称
   */
  materialsNamed(name: string): readonly THREE.MeshStandardMaterial[] {
    return this.byName.get(name) ?? []
  }

  /**
   * 将局部外观补丁属性写入指定标准材质。
   * @param mat 目标标准材质
   * @param patch 外观补丁属性对象
   */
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

  /**
   * 将指定主题规则应用到单个标准材质。
   * @param mat 目标标准材质
   * @param theme 视觉主题配置
   * @param skipColorOverride 是否跳过颜色与自发光覆盖
   */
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

  /**
   * 切换模型材质主题，未命中时回落至首个主题或原始材质。
   * @param themeKey 目标主题键名
   */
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

  /** 还原瞬态材质改动并重新应用当前主题与透视状态。 */
  reapplyCurrentState(): void {
    if (this.activeThemeKey !== null) {
      this.applyTheme(this.activeThemeKey)
      return
    }
    for (const [mat, snap] of this.originals) restoreSnapshot(mat, snap)
    for (const mesh of this.hookedMeshes) notifyPartOverlayRestored(mesh)
    this.applyXrayState()
  }

  /**
   * 开启或关闭外壳透视效果及边缘线框。
   * @param enabled 是否启用透视
   */
  setXray(enabled: boolean): void {
    const wasActive = this.xrayActive
    this.xrayActive = enabled && this.xraySpec !== null
    this.applyXrayState()
    if (wasActive && !this.xrayActive) {
      for (const mesh of this.shellMeshes) notifyPartOverlayRestored(mesh)
    }
  }

  /**
   * 按当前透视开关更新单个外壳材质的透明属性。
   * @param mat 外壳标准材质
   */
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

  /** 同步全部外壳材质与边缘线框的透视状态。 */
  private applyXrayState(): void {
    if (this.xraySpec === null) return
    for (const mat of this.shellMaterials) this.applyXrayToMaterial(mat)
    for (const lines of this.wireframes) lines.visible = this.xrayActive
  }

  /** 注销协调钩子、还原全部原始材质并释放临时资源。 */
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
