/** @fileoverview 部件材质外观控制器，管理独占材质基线、外观应用与资源恢复。 */
import * as THREE from 'three'

import {
  notifyAfterMaterialReplace,
  notifyAfterMaterialStyleApply,
  notifyBeforeMaterialReplace,
  registerPartHook,
  unregisterPartHook,
  type PartMaterialHook,
} from './materialHooks'
import { TransparentGeometry } from './transparentGeometry'

const NEARLY_OPAQUE = 0.999 // 判定是否启用透明通道的不透明度阈值

/** 部件当前的材质外观参数。 */
export interface PartLook {
  /** 不透明度倍率 [0,1]。 */
  opacity: number
  /** 目标染色，null 表示保持原色。 */
  color: THREE.Color | null
  /** 染色混合浓度 [0,1]。 */
  blend: number
  /** 自发光强度。 */
  glow: number
  effect?: PartEffectLook
}

/** 条件效果叠加外观参数。 */
interface PartEffectLook {
  color: THREE.Color | null
  blend: number
  glow: number
  intensity: number
}

/** 支持基础色属性的材质接口。 */
interface ColoredMaterial extends THREE.Material {
  color: THREE.Color
}

/** 支持自发光属性的材质接口。 */
interface GlowingMaterial extends THREE.Material {
  emissive: THREE.Color
  emissiveIntensity: number
}

/**
 * 判断材质是否具备基础色属性。
 * @param material 待检查的材质
 */
function isColored(material: THREE.Material): material is ColoredMaterial {
  return 'color' in material && material.color instanceof THREE.Color
}

/**
 * 判断材质是否具备自发光属性。
 * @param material 待检查的材质
 */
function isGlowing(material: THREE.Material): material is GlowingMaterial {
  return (
    'emissive' in material &&
    material.emissive instanceof THREE.Color &&
    'emissiveIntensity' in material &&
    typeof material.emissiveIntensity === 'number'
  )
}

/** 材质应用外观前的初始状态记录。 */
interface Baseline {
  material: THREE.Material
  opacity: number
  transparent: boolean
  depthWrite: boolean
  forceSinglePass: boolean
  canSortOpacity: boolean
  color: THREE.Color | null
  emissive: THREE.Color | null
  emissiveIntensity: number
}

/** 网格及其原始材质与透明排序资源归属记录。 */
interface Owner {
  mesh: THREE.Mesh
  original: THREE.Material | THREE.Material[]
  sorting: TransparentGeometry | null
  canSortOpacity: boolean
  materials: readonly THREE.Material[]
}

/**
 * 读取网格上的材质数组。
 * @param mesh 目标网格
 */
function materialsOf(mesh: THREE.Mesh): THREE.Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material]
}

/**
 * 提取材质的初始外观基线。
 * @param material 克隆后的材质实例
 * @param canSortGeometry 网格是否支持透明几何排序
 */
function baselineOf(
  material: THREE.Material,
  canSortGeometry: boolean,
): Baseline {
  return {
    material,
    opacity: material.opacity,
    transparent: material.transparent,
    depthWrite: material.depthWrite,
    forceSinglePass: material.forceSinglePass,
    canSortOpacity: canSortGeometry && canSortOpacity(material),
    color: isColored(material) ? material.color.clone() : null,
    emissive: isGlowing(material) ? material.emissive.clone() : null,
    emissiveIntensity: isGlowing(material) ? material.emissiveIntensity : 1,
  }
}

/**
 * 判断材质是否为内置标准网格材质类型。
 * @param material 待检查的材质
 */
function isNativeMaterial(material: THREE.Material): boolean {
  return (
    material instanceof THREE.MeshBasicMaterial ||
    material instanceof THREE.MeshStandardMaterial ||
    material instanceof THREE.MeshLambertMaterial ||
    material instanceof THREE.MeshPhongMaterial ||
    material instanceof THREE.MeshToonMaterial ||
    material instanceof THREE.MeshMatcapMaterial
  )
}

/**
 * 判断材质是否满足透明几何排序前提。
 * @param material 待检查的材质
 */
function canSortOpacity(material: THREE.Material): boolean {
  return (
    isNativeMaterial(material) &&
    !material.transparent &&
    material.depthWrite &&
    material.depthTest &&
    material.blending === THREE.NormalBlending &&
    material.alphaTest === 0 &&
    !material.alphaHash &&
    !material.alphaToCoverage &&
    !(
      material instanceof THREE.MeshPhysicalMaterial &&
      material.transmission > 0
    )
  )
}

/**
 * 同步网格的透明排序资源生命周期。
 * @param owner 网格归属记录
 */
function syncSorting(owner: Owner): void {
  const current = materialsOf(owner.mesh)
  if (current.some((material) => !owner.materials.includes(material))) return
  const needsSorting = current.some(
    (material) => material.transparent && material.forceSinglePass,
  )
  if (needsSorting && owner.canSortOpacity) {
    owner.sorting ??= new TransparentGeometry(owner.mesh)
  } else {
    owner.sorting?.dispose()
    owner.sorting = null
  }
}

/**
 * 比较两次外观参数是否完全一致。
 * @param left 上次应用的外观
 * @param right 本次待应用的外观
 */
function sameLook(left: PartLook | null, right: PartLook): boolean {
  if (left === null) return false
  return (
    left.opacity === right.opacity &&
    left.blend === right.blend &&
    left.glow === right.glow &&
    sameColor(left.color, right.color) &&
    sameEffect(left.effect, right.effect)
  )
}

/**
 * 比较两个颜色对象是否相等或同时为空。
 * @param left 左侧颜色
 * @param right 右侧颜色
 */
function sameColor(
  left: THREE.Color | null,
  right: THREE.Color | null,
): boolean {
  return left === null ? right === null : right !== null && left.equals(right)
}

/**
 * 比较两次条件效果外观参数是否一致。
 * @param left 左侧效果参数
 * @param right 右侧效果参数
 */
function sameEffect(
  left: PartEffectLook | undefined,
  right: PartEffectLook | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right
  return (
    left.blend === right.blend &&
    left.glow === right.glow &&
    left.intensity === right.intensity &&
    sameColor(left.color, right.color)
  )
}

/**
 * 深拷贝一份外观参数快照。
 * @param look 待拷贝的外观参数
 */
function copyLook(look: PartLook): PartLook {
  return {
    ...look,
    color: look.color?.clone() ?? null,
    ...(look.effect === undefined
      ? {}
      : {
          effect: { ...look.effect, color: look.effect.color?.clone() ?? null },
        }),
  }
}

/** 单个部件名下全部网格的材质克隆与外观管理类。 */
export class PartMaterials {
  private readonly baselines: Baseline[] = []
  private readonly owners: Owner[] = []
  private applied: PartLook | null = null
  private reapplying = false
  private readonly partHook: PartMaterialHook = {
    onOverlayRestored: () => {
      if (this.reapplying || this.applied === null) return
      const prev = this.applied
      this.reapplying = true
      try {
        this.applied = null
        this.apply(prev)
      } finally {
        this.reapplying = false
      }
    },
  }

  /**
   * 为部件名下的全部网格创建独占材质克隆并记录初始基线。
   * @param meshes 部件关联的网格列表
   */
  constructor(meshes: readonly THREE.Mesh[]) {
    for (const mesh of meshes) {
      notifyBeforeMaterialReplace(mesh)
      const original = mesh.material
      const clones = materialsOf(mesh).map((material) => material.clone())
      const canSortGeometry = TransparentGeometry.supports(mesh)
      this.owners.push({
        mesh,
        original,
        sorting: null,
        canSortOpacity: canSortGeometry && clones.some(canSortOpacity),
        materials: clones,
      })
      const single = clones[0]
      mesh.material =
        clones.length === 1 && single !== undefined ? single : clones
      for (const clone of clones)
        this.baselines.push(baselineOf(clone, canSortGeometry))
      registerPartHook(mesh, this.partHook)
      notifyAfterMaterialReplace(mesh)
    }
  }

  /**
   * 应用部件外观参数；与上次相同时跳过更新。
   * @param look 当前外观参数
   */
  apply(look: PartLook): void {
    if (sameLook(this.applied, look)) return
    this.applied = copyLook(look)
    for (const base of this.baselines) {
      applyOpacity(base, look.opacity)
      applyColor(base, look)
      applyEffect(base.material, look.effect)
    }
    const hasColorOverride =
      look.color !== null ||
      (look.effect !== undefined && look.effect.intensity > 0)
    for (const owner of this.owners) {
      syncSorting(owner)
      notifyAfterMaterialStyleApply(owner.mesh, hasColorOverride)
    }
  }

  /** 恢复网格原始材质并释放克隆材质与排序资源。 */
  dispose(): void {
    for (const owner of this.owners) {
      unregisterPartHook(owner.mesh, this.partHook)
      notifyBeforeMaterialReplace(owner.mesh)
      owner.sorting?.dispose()
      owner.mesh.material = owner.original
      notifyAfterMaterialReplace(owner.mesh)
    }
    this.owners.length = 0
    for (const base of this.baselines) base.material.dispose()
    this.baselines.length = 0
    this.applied = null
  }
}

/**
 * 按不透明度倍率更新材质透明状态。
 * @param base 材质基线记录
 * @param factor 不透明度倍率
 */
function applyOpacity(base: Baseline, factor: number): void {
  const { material } = base
  material.opacity = base.opacity * factor
  const transparent = base.transparent || material.opacity < NEARLY_OPAQUE
  const depthWrite = base.depthWrite && material.opacity >= NEARLY_OPAQUE
  const forceSinglePass =
    base.forceSinglePass || (base.canSortOpacity && transparent)
  if (
    material.transparent === transparent &&
    material.depthWrite === depthWrite &&
    material.forceSinglePass === forceSinglePass
  )
    return
  material.transparent = transparent
  material.depthWrite = depthWrite
  material.forceSinglePass = forceSinglePass
  material.needsUpdate = true
}

/**
 * 基于材质基线应用基础色与自发光外观。
 * @param base 材质基线记录
 * @param look 当前外观参数
 */
function applyColor(base: Baseline, look: PartLook): void {
  const { material } = base
  if (base.color !== null && isColored(material)) {
    material.color.copy(base.color)
    if (look.color !== null) material.color.lerp(look.color, look.blend)
  }
  if (base.emissive === null || !isGlowing(material)) return
  if (look.color === null || look.glow === 0) {
    material.emissive.copy(base.emissive)
    material.emissiveIntensity = base.emissiveIntensity
    return
  }
  material.emissive.copy(look.color)
  material.emissiveIntensity = look.glow
}

/**
 * 在当前材质外观上叠加条件效果染色与发光。
 * @param material 目标材质
 * @param effect 条件效果参数
 */
function applyEffect(
  material: THREE.Material,
  effect: PartEffectLook | undefined,
): void {
  if (effect === undefined || effect.intensity <= 0) return
  if (isColored(material) && effect.color !== null) {
    material.color.lerp(effect.color, effect.blend * effect.intensity)
  }
  const color = effect.color ?? (isColored(material) ? material.color : null)
  if (!isGlowing(material) || color === null || effect.glow <= 0) return
  const baseGlow = existingGlow(material)
  material.emissive.lerp(color, effect.intensity)
  material.emissiveIntensity = Math.max(
    baseGlow,
    effect.glow * effect.intensity,
  )
}

/**
 * 读取材质当前有效的自发光强度。
 * @param material 支持自发光属性的材质
 */
function existingGlow(material: GlowingMaterial): number {
  return material.emissive.r === 0 &&
    material.emissive.g === 0 &&
    material.emissive.b === 0
    ? 0
    : material.emissiveIntensity
}
