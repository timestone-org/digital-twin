/** @fileoverview 部件图层，管理距离显隐、外观染色、条件效果与节点查询。 */
import {
  partAppearance,
  partEffectActive,
  partEffectIntensity,
  type TwinPart,
  type TwinPartColor,
  type TwinPartEffectValues,
  type TwinPartValue,
  type TwinPartValues,
} from '@dt/twin-config'
import * as THREE from 'three'

import { distanceResolver, type DistanceContext } from './distanceContext'
import { resolveVisibility } from './distanceRules'
import { meshesOfNames, objectsOfNames, type NodeIndex } from './nodeIndex'
import { PartMaterials, type PartLook } from './partMaterials'
import { ColorSpecCache } from './themeColor'

/** 单个部件及其关联节点、包围盒、材质与效果状态。 */
interface PartEntry {
  part: TwinPart
  objects: THREE.Object3D[]
  /** 部件世界包围盒，未命中节点时为 null。 */
  box: THREE.Box3 | null
  /** 包围盒中心坐标，无包围盒时为 null。 */
  center: THREE.Vector3 | null
  /** 部件专属材质控制器，无需变更外观时为 null。 */
  materials: PartMaterials | null
  /** 部件独立的取色暂存对象。 */
  scratch: THREE.Color
  fade: number
  elapsedMs: number
  wasActive: boolean
}

/**
 * 提取有效且未过期的实时读数值，否则返回 undefined。
 * @param entry 部件实时读数条目
 */
function usablePartValue(entry: TwinPartValue | undefined): unknown {
  if (
    entry === undefined ||
    entry.state === 'pending' ||
    entry.state === 'error' ||
    entry.isStale === true
  ) {
    return undefined
  }
  return entry.value
}

/**
 * 计算一组对象的合并世界包围盒，无有效几何时返回 null。
 * @param objects 场景对象列表
 */
function boxOf(objects: readonly THREE.Object3D[]): THREE.Box3 | null {
  if (objects.length === 0) return null
  const box = new THREE.Box3()
  for (const object of objects) box.expandByObject(object)
  return box.isEmpty() ? null : box
}

/**
 * 判断部件配置是否会修改材质外观。
 * @param part 部件配置
 */
function changesMaterials(part: TwinPart): boolean {
  return (
    part.visibility.fade !== null ||
    part.look.opacity < 1 ||
    part.look.color !== '' ||
    part.tint !== null ||
    (part.effect !== undefined && part.effect !== null)
  )
}

/** 模型部件图层，负责更新显隐、外观与条件效果并支持空间查询。 */
export class PartsLayer {
  private entries: PartEntry[] = []
  private values: TwinPartValues = {}
  private effectValues: TwinPartEffectValues = {}
  private forcedHidden: ReadonlySet<THREE.Object3D> = new Set()
  private baselineVisibility: ReadonlyMap<THREE.Object3D, boolean> = new Map()
  private readonly touchedVisibility = new Set<THREE.Object3D>()
  private readonly colors: ColorSpecCache

  /**
   * 创建部件图层实例。
   * @param host 用于解析主题色变量的宿主元素
   */
  constructor(host: HTMLElement | null = null) {
    this.colors = new ColorSpecCache(host)
  }

  /**
   * 按模型节点索引与部件配置构建图层条目。
   * @param index 模型节点索引
   * @param parts 归一化后的部件配置列表
   */
  build(index: NodeIndex, parts: readonly TwinPart[]): void {
    this.clear()
    this.baselineVisibility = index.initialVisible
    this.colors.clear()
    for (const part of parts) {
      const objects = objectsOfNames(index, part.nodes)
      const box = boxOf(objects)
      this.entries.push({
        part,
        objects,
        box,
        center: box === null ? null : box.getCenter(new THREE.Vector3()),
        materials: changesMaterials(part)
          ? new PartMaterials(meshesOfNames(index, part.nodes))
          : null,
        scratch: new THREE.Color(),
        fade: 1,
        elapsedMs: 0,
        wasActive: false,
      })
    }
  }

  /**
   * 更新各部件的实时状态染色读数。
   * @param values 按部件 ID 索引的实时值映射
   */
  setValues(values: TwinPartValues): void {
    this.values = values
  }

  /**
   * 设置需强制隐藏的场景对象集合。
   * @param objects 强制隐藏的对象集合
   */
  setForcedHidden(objects: ReadonlySet<THREE.Object3D>): void {
    this.forcedHidden = objects
  }

  /**
   * 更新各部件的条件效果读数。
   * @param values 按部件 ID 索引的效果读数映射
   */
  setEffectValues(values: TwinPartEffectValues): void {
    this.effectValues = values
  }

  /**
   * 按帧间隔推进部件条件效果状态。
   * @param deltaSeconds 距上一帧经过的秒数
   */
  update(deltaSeconds: number): void {
    for (const entry of this.entries) {
      if (entry.part.effect === undefined || entry.part.effect === null)
        continue
      const active = this.syncEffect(entry)
      if (active && deltaSeconds > 0) entry.elapsedMs += deltaSeconds * 1000
      this.dress(entry)
    }
  }

  /**
   * 按当前取景上下文更新全部部件的显隐与外观。
   * @param context 当前帧的取景上下文
   */
  apply(context: DistanceContext): void {
    for (const entry of this.entries) {
      const state = resolveVisibility(
        entry.part.visibility,
        distanceResolver(context, entry.center, entry.center),
      )
      for (const object of entry.objects) {
        this.touchedVisibility.add(object)
        object.visible = state.visible && !this.forcedHidden.has(object)
      }
      entry.fade = state.opacity
      this.dress(entry)
    }
  }

  /** 仅应用部件配置外观，不更改显隐状态或计算距离规则。 */
  applyAppearance(): void {
    for (const entry of this.entries) {
      entry.fade = 1
      this.dress(entry)
    }
  }

  /**
   * 根据命中的场景对象沿祖先链查找所属部件配置。
   * @param object 命中的场景对象
   */
  partAt(object: THREE.Object3D): TwinPart | null {
    for (let node: THREE.Object3D | null = object; node; node = node.parent) {
      const owner = this.entries.find((entry) => entry.objects.includes(node))
      if (owner !== undefined) return owner.part
    }
    return null
  }

  /**
   * 获取指定部件的世界包围盒中心坐标。
   * @param partId 部件 ID
   */
  centerOf(partId: string): THREE.Vector3 | null {
    return (
      this.entries.find((entry) => entry.part.id === partId)?.center ?? null
    )
  }

  /**
   * 获取指定部件命中的原始场景对象列表。
   * @param partId 部件 ID
   */
  objectsOf(partId: string): readonly THREE.Object3D[] {
    return this.entries.find((entry) => entry.part.id === partId)?.objects ?? []
  }

  /**
   * 获取指定部件的世界包围盒。
   * @param partId 部件 ID
   */
  boxOf(partId: string): THREE.Box3 | null {
    return this.entries.find((entry) => entry.part.id === partId)?.box ?? null
  }

  /** 复原受影响节点可见性并释放全部部件材质资源。 */
  dispose(): void {
    this.clear()
  }

  /**
   * 将计算后的外观参数应用到单个部件材质。
   * @param entry 部件条目
   */
  private dress(entry: PartEntry): void {
    const look = this.lookOf(entry)
    entry.materials?.apply({ ...look, opacity: look.opacity * entry.fade })
  }

  /**
   * 计算指定部件当前的材质外观参数。
   * @param entry 部件条目
   */
  private lookOf(entry: PartEntry): PartLook {
    const appearance = partAppearance(
      entry.part,
      usablePartValue(this.values[entry.part.id]),
    )
    return {
      opacity: appearance.opacity,
      color: this.colorOf(appearance.color, entry.scratch),
      blend: appearance.blend,
      glow: appearance.glow,
      ...this.effectLook(entry),
    }
  }

  /**
   * 计算指定部件当前生效的条件效果外观字段。
   * @param entry 部件条目
   */
  private effectLook(entry: PartEntry): Pick<PartLook, 'effect'> {
    const effect = entry.part.effect
    if (effect === undefined || effect === null || !this.syncEffect(entry)) {
      return {}
    }
    return {
      effect: {
        color: effect.color === '' ? null : this.colors.get(effect.color),
        blend: effect.blend,
        glow: effect.glow,
        intensity: partEffectIntensity(effect, entry.elapsedMs),
      },
    }
  }

  /**
   * 同步部件条件效果的激活状态并返回是否处于激活中。
   * @param entry 部件条目
   */
  private syncEffect(entry: PartEntry): boolean {
    const effect = entry.part.effect
    const active =
      effect !== undefined &&
      effect !== null &&
      partEffectActive(
        effect,
        usablePartValue(this.effectValues[entry.part.id]),
      )
    if (active && !entry.wasActive) entry.elapsedMs = 0
    entry.wasActive = active
    return active
  }

  /**
   * 将部件颜色定义解析为颜色对象，无法解析时返回 null。
   * @param color 部件颜色定义
   * @param scratch 用于插值计算的暂存颜色对象
   */
  private colorOf(
    color: TwinPartColor,
    scratch: THREE.Color,
  ): THREE.Color | null {
    if (color.kind === 'none') return null
    if (color.kind === 'solid') return this.colors.get(color.spec)
    const from = this.colors.get(color.from)
    const to = this.colors.get(color.to)
    if (from === null || to === null) return from ?? to
    return scratch.copy(from).lerp(to, color.t)
  }

  /** 复原节点可见性并释放全部已创建的部件材质控制器。 */
  private clear(): void {
    for (const object of this.touchedVisibility) {
      const baseline = this.baselineVisibility.get(object) ?? true
      object.visible = baseline && !this.forcedHidden.has(object)
    }
    this.touchedVisibility.clear()
    for (const entry of [...this.entries].reverse()) entry.materials?.dispose()
    this.entries = []
  }
}
