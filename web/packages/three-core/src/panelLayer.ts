/** @fileoverview 信息牌图层，管理卡片的创建、朝向、缩放、字段值与距离显隐。 */
import type {
  TwinAnchor,
  TwinBillboardMode,
  TwinPanel,
  Vec3,
} from '@dt/twin-config'
import { EMPTY_PANEL_VALUES } from '@dt/twin-config'
import type { TwinPanelValues } from '@dt/twin-config'
import * as THREE from 'three'

import { panelPositionOf } from './distanceBasis'
import { resolveColorSpec } from './themeColor'
import { PanelSurface } from './panelSurface'
import { distanceResolver, type DistanceContext } from './distanceContext'
import { resolveVisibility } from './distanceRules'
import {
  buildPanelCard,
  paintPanelField,
  type PanelFieldView,
} from './panelCard'

/** 单张信息牌及其关联表面、引线与字段视图。 */
interface PanelEntry {
  panel: TwinPanel
  label: PanelSurface
  leader: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial> | null
  fields: PanelFieldView[]
}

const UP = new THREE.Vector3(0, 1, 0) // 水平朝向模式的竖直参考轴

/**
 * 将配置中的角度欧拉值转换为弧度制欧拉对象。
 * @param rotation 配置中的角度欧拉值
 */
function eulerOf(rotation: Vec3): THREE.Euler {
  return new THREE.Euler(
    THREE.MathUtils.degToRad(rotation[0]),
    THREE.MathUtils.degToRad(rotation[1]),
    THREE.MathUtils.degToRad(rotation[2]),
    'XYZ',
  )
}

/**
 * 按指定朝向模式更新信息牌姿态。
 * @param label 信息牌对象
 * @param mode 朝向模式
 * @param camera 当前相机
 */
function applyBillboard(
  label: THREE.Object3D,
  mode: TwinBillboardMode,
  camera: THREE.Camera,
): void {
  if (mode === 'fixed') return
  if (mode === 'face') {
    label.quaternion.copy(camera.quaternion)
    return
  }
  const toCamera = camera.position.clone().sub(label.position)
  toCamera.y = 0
  if (toCamera.lengthSq() === 0) return
  label.quaternion.setFromUnitVectors(
    new THREE.Vector3(0, 0, 1),
    toCamera.normalize(),
  )
  label.up.copy(UP)
}

const CARD_WIDTH_RATIO = 0.0005 // 卡片基准宽度相对模型对角线的比例
const MIN_CARD_SCALE = 1e-4 // 卡片基准缩放下限
const MAX_CARD_SCALE = 10 // 卡片基准缩放上限

/** 信息牌图层，按配置创建并驱动全部信息牌。 */
export class PanelLayer {
  readonly group = new THREE.Group()
  private entries: PanelEntry[] = []
  private baseScale = MIN_CARD_SCALE

  /**
   * 创建信息牌图层实例。
   * @param host 用于解析主题色变量的宿主元素
   */
  constructor(private readonly host: HTMLElement | null = null) {
    this.group.name = 'twin-panels'
  }

  /**
   * 按模型体量重算全部信息牌的基准缩放。
   * @param modelDiagonal 模型包围盒对角线长度
   */
  setWorldScale(modelDiagonal: number): void {
    const usable =
      Number.isFinite(modelDiagonal) && modelDiagonal > 0 ? modelDiagonal : 1
    this.baseScale = Math.min(
      MAX_CARD_SCALE,
      Math.max(MIN_CARD_SCALE, usable * CARD_WIDTH_RATIO),
    )
    for (const entry of this.entries) {
      this.applyScale(entry)
    }
  }

  /**
   * 按基准缩放与卡片倍率更新单张信息牌尺寸。
   * @param entry 信息牌条目
   */
  private applyScale(entry: PanelEntry): void {
    entry.label.scale.setScalar(this.baseScale * entry.panel.style.scale)
  }

  /**
   * 按当前相机更新每张信息牌的朝向与正背面状态。
   * @param camera 当前相机
   */
  faceCamera(camera: THREE.Camera): void {
    for (const entry of this.entries) {
      applyBillboard(entry.label, entry.panel.billboard, camera)
      if (entry.panel.billboard === 'fixed')
        entry.label.updateReadingSide(camera)
    }
  }

  /**
   * 按配置重建全部可见信息牌。
   * @param panels 归一化后的信息牌列表
   * @param anchors 归一化后的锚点列表
   */
  build(panels: readonly TwinPanel[], anchors: readonly TwinAnchor[]): void {
    this.clear()
    for (const panel of panels) {
      if (!panel.visibility.visible) continue
      this.entries.push(this.createEntry(panel, anchors))
    }
    this.setValues(EMPTY_PANEL_VALUES)
  }

  /**
   * 刷新全部信息牌的字段显示值。
   * @param values 信息牌字段值映射表
   */
  setValues(values: TwinPanelValues): void {
    for (const entry of this.entries) {
      const before = entry.label.element.textContent
      for (const view of entry.fields) {
        paintPanelField(view, values)
      }
      if (before !== entry.label.element.textContent)
        entry.label.invalidateBounds()
    }
  }

  /**
   * 按当前取景距离更新全部信息牌的显隐与不透明度。
   * @param context 当前帧的取景上下文
   */
  applyDistance(context: DistanceContext): void {
    for (const entry of this.entries) {
      const state = resolveVisibility(
        entry.panel.visibility,
        distanceResolver(context, entry.label.position, null),
      )
      if (entry.leader) {
        entry.leader.visible = state.visible
        entry.leader.material.opacity = 0.42 * state.opacity
      }
      entry.label.visible = state.visible
      entry.label.element.style.opacity = String(state.opacity)
    }
  }

  /** 清空并释放图层内全部信息牌资源。 */
  dispose(): void {
    this.clear()
  }

  /**
   * 创建单张信息牌条目并加入图层组。
   * @param panel 信息牌配置
   * @param anchors 锚点列表
   */
  private createEntry(
    panel: TwinPanel,
    anchors: readonly TwinAnchor[],
  ): PanelEntry {
    const card = buildPanelCard(panel)
    const label = new PanelSurface(card.mount)
    label.proxy.material.depthTest = panel.ignoreModelOcclusion !== true
    label.position.set(...panelPositionOf(panel, anchors))
    if (panel.billboard === 'fixed') {
      label.quaternion.setFromEuler(eulerOf(panel.rotation))
    }
    label.scale.setScalar(this.baseScale * panel.style.scale)
    this.group.add(label)
    const leader = this.makeLeader(panel, label.position)
    if (leader) this.group.add(leader)
    return { panel, label, leader, fields: card.fields }
  }

  /**
   * 按配置为信息牌创建指向原点的引线。
   * @param panel 信息牌配置
   * @param end 信息牌所在位置
   */
  private makeLeader(panel: TwinPanel, end: THREE.Vector3) {
    if (!panel.leaderToOrigin || panel.offset.every((axis) => axis === 0))
      return null
    const start = end.clone().sub(new THREE.Vector3(...panel.offset))
    const color = resolveColorSpec(panel.style.accent, this.host)
    if (!color) return null
    return new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([start, end]),
      new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      }),
    )
  }

  /** 移除并释放全部信息牌对象及其引线与 DOM 元素。 */
  private clear(): void {
    for (const entry of this.entries) {
      if (entry.leader) {
        this.group.remove(entry.leader)
        entry.leader.geometry.dispose()
        entry.leader.material.dispose()
      }
      entry.label.dispose()
      entry.label.element.remove()
      this.group.remove(entry.label)
    }
    this.entries = []
  }
}
