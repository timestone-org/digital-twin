/** @fileoverview 统一管理部件、锚点、箭头、信息牌、能量流与场景特效覆盖层的生命周期与更新。 */
import type {
  TwinPart,
  TwinAnchorValues,
  TwinArrowValues,
  TwinConfig,
  TwinFlowValues,
  TwinPanel,
  TwinAnchor,
  TwinPanelValues,
  TwinPartEffectValues,
  TwinPartValues,
  Vec3,
} from '@dt/twin-config'
import * as THREE from 'three'

import { AnchorLayer } from './anchorLayer'
import { ArrowLayer } from './arrowLayer'
import type { DistanceContext } from './distanceContext'
import { FlowLayer } from './flowLayer'
import type { NodeIndex } from './nodeIndex'
import { PanelLayer } from './panelLayer'
import { PartsLayer } from './partsLayer'
import { SceneEffectsLayer } from './sceneEffects'

/** 各覆盖层消费的实时值集合。 */
export interface SceneLayerValues {
  /** 部件实时值。 */
  parts: TwinPartValues
  effectParts?: TwinPartEffectValues
  anchors: TwinAnchorValues
  arrows: TwinArrowValues
  panels: TwinPanelValues
  flows: TwinFlowValues
}

/** 聚合管理场景全部覆盖层的构建、取值更新、距离规则与销毁。 */
export class SceneLayers {
  /** 覆盖层共享根节点。 */
  readonly root = new THREE.Scene()

  readonly anchors: AnchorLayer
  readonly arrows: ArrowLayer
  readonly panels: PanelLayer
  readonly flows: FlowLayer
  readonly effects: SceneEffectsLayer
  /** 部件状态与外观控制层。 */
  readonly parts: PartsLayer

  /** 用于标签挂载与主题色解析的宿主元素。 */
  private readonly host: HTMLElement | null

  /** 上次执行距离规则时的相机位置。 */
  private readonly lastCamera = new THREE.Vector3(NaN, NaN, NaN)
  private readonly lastTarget = new THREE.Vector3(NaN, NaN, NaN)
  /** 标记数据变化，要求下次更新重新应用距离规则。 */
  private distanceDirty = true

  /**
   * 创建覆盖层集合实例。
   * @param host 宿主元素
   * @param openPartDetail 打开部件详情的回调
   */
  constructor(
    host: HTMLElement | null,
    private readonly openPartDetail?: (part: TwinPart) => void,
  ) {
    this.root.name = 'twin-overlays'
    this.host = host
    this.parts = new PartsLayer(host)
    this.anchors = new AnchorLayer(host)
    this.arrows = new ArrowLayer(host)
    this.panels = new PanelLayer(host)
    this.flows = new FlowLayer(host)
    this.effects = new SceneEffectsLayer()
  }

  /**
   * 将全部覆盖层挂载到目标场景。
   * @param scene 目标三维场景
   */
  addTo(scene: THREE.Scene): void {
    this.root.add(
      this.anchors.group,
      this.arrows.group,
      this.panels.group,
      this.flows.group,
      this.effects.group,
    )
    scene.add(this.root)
  }

  /**
   * 按配置重建所有覆盖层并应用初始实时值。
   * @param config 归一化后的孪生配置
   * @param values 各覆盖层实时值集合
   * @param nodeIndex 模型节点名称索引
   */
  build(
    config: TwinConfig,
    values: SceneLayerValues,
    nodeIndex: NodeIndex,
  ): void {
    this.distanceDirty = true
    this.parts.build(nodeIndex, config.parts)
    const open = this.openPartDetail
    const targets = open
      ? new Map(
          config.parts.map((part) => [part.id, () => open(part)] as const),
        )
      : undefined
    this.anchors.build(config.anchors, targets)
    this.arrows.build(config.arrows)
    this.panels.build(config.panels, config.anchors)
    this.flows.build(config.flows, config.anchors)
    this.effects.build(config.model.sceneEffects, this.host)
    this.setValues(values)
  }

  /**
   * 仅重建信息牌图层并应用最新取值。
   * @param panels 信息牌配置列表
   * @param anchors 锚点配置列表
   * @param values 信息牌实时值
   */
  rebuildPanels(
    panels: readonly TwinPanel[],
    anchors: readonly TwinAnchor[],
    values: TwinPanelValues,
  ): void {
    this.panels.build(panels, anchors)
    this.panels.setValues(values)
    this.distanceDirty = true
  }

  /**
   * 更新各覆盖层的实时值而不重建图层对象。
   * @param values 各覆盖层实时值集合
   */
  setValues(values: SceneLayerValues): void {
    this.distanceDirty = true
    this.parts.setValues(values.parts)
    this.parts.setEffectValues(values.effectParts ?? {})
    this.anchors.setValues(values.anchors)
    this.arrows.setValues(values.arrows)
    this.panels.setValues(values.panels)
    this.flows.setValues(values.flows)
  }

  /**
   * 设置手动隐藏的节点集合。
   * @param objects 需要强制隐藏的对象集合
   */
  setForcedHidden(objects: ReadonlySet<THREE.Object3D>): void {
    this.distanceDirty = true
    this.parts.setForcedHidden(objects)
  }

  /**
   * 按当前视距上下文更新各覆盖层的距离显隐与渐变规则。
   * @param context 当前帧相机与目标点上下文
   */
  applyDistanceRules(context: DistanceContext): void {
    const still =
      !this.distanceDirty &&
      this.lastCamera.equals(context.cameraPosition) &&
      this.lastTarget.equals(context.orbitTarget)
    if (still) return
    this.lastCamera.copy(context.cameraPosition)
    this.lastTarget.copy(context.orbitTarget)
    this.distanceDirty = false
    this.parts.apply(context)
    this.anchors.applyDistance(context)
    this.arrows.applyDistance(context)
    this.panels.applyDistance(context)
    this.flows.applyDistance(context)
  }

  /**
   * 更新场景特效层使用的世界坐标基准原点。
   * @param origin 基准原点坐标
   */
  setFrameOrigin(origin: Vec3): void {
    this.effects.setOrigin(origin)
  }

  /**
   * 按模型体量同步各覆盖层的基准缩放比例。
   * @param modelDiagonal 模型包围盒对角线长度
   */
  setWorldScale(modelDiagonal: number): void {
    this.anchors.setWorldScale(modelDiagonal)
    this.arrows.setWorldScale(modelDiagonal)
    this.panels.setWorldScale(modelDiagonal)
    this.flows.setWorldScale(modelDiagonal)
    this.effects.setWorldScale(modelDiagonal)
  }

  /**
   * 推进动态图层动画并更新信息牌朝向。
   * @param deltaSeconds 本帧经过秒数
   * @param camera 当前场景相机
   */
  update(deltaSeconds: number, camera: THREE.Camera): void {
    this.parts.update(deltaSeconds)
    if (deltaSeconds > 0) {
      this.flows.update(deltaSeconds)
      this.effects.update(deltaSeconds)
    }
    this.panels.faceCamera(camera)
  }

  /** 释放所有覆盖层占用的资源。 */
  dispose(): void {
    this.parts.dispose()
    this.anchors.dispose()
    this.arrows.dispose()
    this.panels.dispose()
    this.flows.dispose()
    this.effects.dispose()
  }
}
