/**
 * @fileoverview 统一特效舞台的辅助几何（坐标轴/包围盒）管理、模型装载与干净截图助手。
 */
import type { DtIntent, EffectPluginPreviewSpec } from '@dt/contracts'
import {
  SAFE_THREE_API,
  buildPreviewStageModel,
  captureSnapshotDataUrl,
  computeAutoCoordTransform,
  disposeSceneGraph,
  frameObject,
  inspectModelStructure,
  loadTwinModel,
  type DisposableResource,
  type EffectPluginDiagnostic,
  type EffectPluginInstanceSpec,
  type ModelStructureSnapshot,
  type SceneCore,
  type StageCoordTransform,
  type TwinModelAsset,
} from '@dt/three-core'
import { uploadEffectPluginThumbnail } from '@/api/effectPlugins'
import { DEFAULT_MODEL_EFFECT } from '@dt/twin-config'

/** 舞台辅助几何对象的最小控制接口。 */
interface HelperNode {
  visible: boolean
  removeFromParent(): void
  position: { set(x: number, y: number, z: number): void }
}

/** 舞台坐标轴与包围盒辅助对象状态集合。 */
export interface StageHelpersState {
  axes: HelperNode | null
  axesDisposables: DisposableResource[]
  bbox: HelperNode | null
  bboxDisposables: DisposableResource[]
}

/** 模型在世界空间下的轴对齐包围盒边界。 */
interface WorldBounds {
  minX: number
  minY: number
  minZ: number
  maxX: number
  maxY: number
  maxZ: number
}

/**
 * 计算模型根节点在世界坐标系下的包围盒边界。
 * @param root 模型根节点
 */
function measureWorldBounds(root: TwinModelAsset['root']): WorldBounds | null {
  root.updateMatrixWorld(true)
  let hasPoint = false
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  const corner = new SAFE_THREE_API.Vector3()
  root.traverse((obj) => {
    if (!(obj instanceof SAFE_THREE_API.Mesh)) return
    const geom = obj.geometry as {
      boundingBox: {
        min: { x: number; y: number; z: number }
        max: { x: number; y: number; z: number }
      } | null
      computeBoundingBox: () => void
    }
    if (geom.boundingBox === null) geom.computeBoundingBox()
    const box = geom.boundingBox
    if (box === null) return
    const xs = [box.min.x, box.max.x]
    const ys = [box.min.y, box.max.y]
    const zs = [box.min.z, box.max.z]
    for (const x of xs) {
      for (const y of ys) {
        for (const z of zs) {
          corner.set(x, y, z).applyMatrix4(obj.matrixWorld)
          hasPoint = true
          if (corner.x < minX) minX = corner.x
          if (corner.y < minY) minY = corner.y
          if (corner.z < minZ) minZ = corner.z
          if (corner.x > maxX) maxX = corner.x
          if (corner.y > maxY) maxY = corner.y
          if (corner.z > maxZ) maxZ = corner.z
        }
      }
    }
  })
  return hasPoint ? { minX, minY, minZ, maxX, maxY, maxZ } : null
}

/**
 * 移除单个辅助对象并释放其关联资源。
 * @param node 辅助对象节点
 * @param disposables 待释放的资源列表
 */
function disposeHelperEntry(
  node: HelperNode | null,
  disposables: DisposableResource[],
): void {
  if (node !== null) node.removeFromParent()
  for (const res of disposables) res.dispose()
  disposables.length = 0
}

/**
 * 销毁当前挂载的坐标轴与包围盒辅助对象并释放资源。
 * @param state 辅助对象状态集合
 */
export function disposeStageHelpers(state: StageHelpersState): void {
  disposeHelperEntry(state.axes, state.axesDisposables)
  state.axes = null
  disposeHelperEntry(state.bbox, state.bboxDisposables)
  state.bbox = null
}

/**
 * 构建指定尺寸的三维坐标轴辅助对象。
 * @param size 坐标轴长度
 */
function buildAxesHelper(size: number): {
  node: HelperNode
  disposables: DisposableResource[]
} {
  const geom = new SAFE_THREE_API.BufferGeometry()
  geom.setAttribute(
    'position',
    new SAFE_THREE_API.Float32BufferAttribute(
      [0, 0, 0, size, 0, 0, 0, 0, 0, 0, size, 0, 0, 0, 0, 0, 0, size],
      3,
    ),
  )
  geom.setAttribute(
    'color',
    new SAFE_THREE_API.Float32BufferAttribute(
      [
        1, 0.25, 0.25, 1, 0.25, 0.25, 0.25, 1, 0.35, 0.25, 1, 0.35, 0.25, 0.65,
        1, 0.25, 0.65, 1,
      ],
      3,
    ),
  )
  const mat = new SAFE_THREE_API.LineBasicMaterial({ vertexColors: true })
  const lines = new SAFE_THREE_API.LineSegments(geom, mat)
  lines.name = 'workspace-axes-helper'
  return { node: lines, disposables: [geom, mat] }
}

/**
 * 根据世界包围盒边界构建线框辅助对象。
 * @param bounds 模型世界包围盒边界
 */
function buildBboxHelper(bounds: WorldBounds): {
  node: HelperNode
  disposables: DisposableResource[]
} {
  const sx = Math.max(0.02, bounds.maxX - bounds.minX)
  const sy = Math.max(0.02, bounds.maxY - bounds.minY)
  const sz = Math.max(0.02, bounds.maxZ - bounds.minZ)
  const boxGeom = new SAFE_THREE_API.BoxGeometry(sx, sy, sz)
  const edges = new SAFE_THREE_API.EdgesGeometry(boxGeom)
  boxGeom.dispose()
  const mat = new SAFE_THREE_API.LineBasicMaterial({
    color: new SAFE_THREE_API.Color('#38bdf8'),
  })
  const lines = new SAFE_THREE_API.LineSegments(edges, mat)
  lines.name = 'workspace-bbox-helper'
  lines.position.set(
    (bounds.minX + bounds.maxX) * 0.5,
    (bounds.minY + bounds.maxY) * 0.5,
    (bounds.minZ + bounds.maxZ) * 0.5,
  )
  return { node: lines, disposables: [edges, mat] }
}

/**
 * 按开关状态重建舞台中的坐标轴与包围盒辅助线。
 * @param state 辅助对象状态集合
 * @param scene 当前舞台场景
 * @param root 目标模型根节点
 * @param showAxes 是否显示坐标轴
 * @param showBbox 是否显示包围盒
 */
export function syncStageHelpers(
  state: StageHelpersState,
  scene: SceneCore | null,
  root: TwinModelAsset['root'] | null,
  showAxes: boolean,
  showBbox: boolean,
): void {
  disposeStageHelpers(state)
  if (scene === null || root === null) return
  const bounds = showAxes || showBbox ? measureWorldBounds(root) : null
  if (showAxes) {
    const diag =
      bounds === null
        ? 2
        : Math.hypot(
            bounds.maxX - bounds.minX,
            bounds.maxY - bounds.minY,
            bounds.maxZ - bounds.minZ,
          )
    const built = buildAxesHelper(Math.max(1, diag * 0.45))
    state.axes = built.node
    state.axesDisposables = built.disposables
    scene.scene.add(built.node as unknown as TwinModelAsset['root'])
  }
  if (showBbox && bounds !== null) {
    const built = buildBboxHelper(bounds)
    state.bbox = built.node
    state.bboxDisposables = built.disposables
    scene.scene.add(built.node as unknown as TwinModelAsset['root'])
  }
}

/**
 * 暂时隐藏辅助线并截取干净的舞台画面，完成后恢复可见性。
 * @param scene 当前舞台场景
 * @param helpers 辅助对象状态集合
 */
export function captureCleanStageSnapshot(
  scene: SceneCore,
  helpers: StageHelpersState,
): string | null {
  const prevAxes = helpers.axes?.visible ?? false
  const prevBbox = helpers.bbox?.visible ?? false
  try {
    if (helpers.axes !== null) helpers.axes.visible = false
    if (helpers.bbox !== null) helpers.bbox.visible = false
    return captureSnapshotDataUrl(scene)
  } finally {
    if (helpers.axes !== null) helpers.axes.visible = prevAxes
    if (helpers.bbox !== null) helpers.bbox.visible = prevBbox
  }
}

/**
 * 根据变量、主题与透视开关构造模型特效宿主参数与覆盖项。
 * @param variables 当前模拟变量值
 * @param previewTheme 预览主题名称
 * @param previewXray 是否开启外壳透视
 */
export function buildStageModelEffectArgs(
  variables: Readonly<Record<string, number>>,
  previewTheme: string,
  previewXray: boolean,
) {
  const hasSim = Object.keys(variables).length > 0
  return {
    config: {
      ...DEFAULT_MODEL_EFFECT,
      enabled: true,
      theme: previewTheme,
      xray: previewXray,
    },
    overrides: {
      ...(previewTheme !== '' ? { theme: previewTheme } : {}),
      xray: previewXray,
      ...(hasSim ? { varOverrides: variables } : {}),
    },
  }
}

/**
 * 加载真实模型或创建单插件演示几何模型。
 * @param modelUrl 目标模型地址
 * @param previewSpec 单插件预览舞台规格
 * @param signal 可选的中止信号
 */
export async function resolveStageModelRoot(
  modelUrl: string | undefined,
  previewSpec: EffectPluginPreviewSpec | undefined,
  signal: AbortSignal,
): Promise<TwinModelAsset['root'] | null> {
  if (signal.aborted) return null
  const url = modelUrl?.trim() ?? ''
  if (url === '') {
    return buildPreviewStageModel(
      previewSpec?.stageGeometry ?? 'box',
      previewSpec?.stageSize ?? [2.4, 2.0, 2.0],
    )
  }
  const loaded = await loadTwinModel(url, { signal })
  if (signal.aborted) {
    disposeSceneGraph(loaded.root)
    return null
  }
  return loaded.root
}

/**
 * 将新模型挂载到舞台并同步相机、坐标变换、辅助线与结构快照。
 * @param params 挂载目标、预览模式与辅助线显示选项
 */
export function attachStageModelRoot(params: {
  scene: SceneCore
  root: TwinModelAsset['root']
  mode: 'single' | 'model'
  hasRealModel: boolean
  previewSpec: EffectPluginPreviewSpec | undefined
  coordTransform: StageCoordTransform | null
  helpers: StageHelpersState
  showAxes: boolean
  showBbox: boolean
}): {
  coordTransform: StageCoordTransform | null
  structure: ModelStructureSnapshot
} {
  params.scene.modelRoot.add(params.root)
  applyStagePreviewCamera(
    params.scene,
    params.root,
    params.mode,
    params.hasRealModel,
    params.previewSpec,
  )
  const coordTransform =
    params.mode === 'single'
      ? params.hasRealModel
        ? computeAutoCoordTransform(params.root)
        : null
      : params.coordTransform
  syncStageHelpers(
    params.helpers,
    params.scene,
    params.root,
    params.showAxes,
    params.showBbox,
  )
  return { coordTransform, structure: inspectModelStructure(params.root) }
}

/**
 * 截取干净画面并上传为特效插件封面。
 * @param scene 当前舞台场景
 * @param helpers 辅助对象状态集合
 * @param pluginId 目标插件 ID
 */
export async function captureAndUploadStageCover(
  scene: SceneCore,
  helpers: StageHelpersState,
  pluginId: string,
): Promise<
  { ok: true; thumbnailUrl: string } | { ok: false; message: string }
> {
  const dataUrl = captureCleanStageSnapshot(scene, helpers)
  if (dataUrl === null) return { ok: false, message: '当前画面暂无法截取封面' }
  try {
    const updated = await uploadEffectPluginThumbnail(pluginId, dataUrl)
    return { ok: true, thumbnailUrl: updated.thumbnailUrl }
  } catch (caught) {
    return {
      ok: false,
      message: caught instanceof Error ? caught.message : '封面上传失败',
    }
  }
}

/**
 * 判断单插件舞台是否满足自动截取封面的全部条件。
 * @param params 自动截封面所需的状态与开关参数
 */
export function isReadyForAutoCover(params: {
  mode: 'single' | 'model'
  auto: boolean
  canCap: boolean
  pluginId: string | null | undefined
  alreadyCaptured: boolean
  loading: boolean
  hasRoot: boolean
  status: EffectPluginDiagnostic['status'] | undefined
  hasCore: boolean
}): boolean {
  return (
    params.mode === 'single' &&
    params.auto &&
    params.canCap &&
    Boolean(params.pluginId) &&
    !params.alreadyCaptured &&
    !params.loading &&
    params.hasRoot &&
    params.status === 'active' &&
    params.hasCore
  )
}

/**
 * 按预览相机规格或自动包围盒调整当前舞台相机。
 * @param scene 当前舞台场景
 * @param root 目标模型根节点
 * @param mode 当前工作台模式
 * @param hasRealModel 是否已加载真实模型
 * @param previewSpec 单插件预览舞台规格
 */
export function applyStagePreviewCamera(
  scene: SceneCore,
  root: TwinModelAsset['root'],
  mode: 'single' | 'model',
  hasRealModel: boolean,
  previewSpec: EffectPluginPreviewSpec | undefined,
): void {
  const cam = previewSpec?.camera
  if (mode === 'single' && !hasRealModel && cam !== undefined) {
    scene.camera.position.set(cam.position[0], cam.position[1], cam.position[2])
    scene.controls.target.set(cam.target[0], cam.target[1], cam.target[2])
    scene.controls.update()
    return
  }
  frameObject(scene, root)
}

/**
 * 生成单插件实例的身份标识键。
 * @param spec 单插件实例规格
 */
export function singleSpecIdentity(
  spec: EffectPluginInstanceSpec | null,
): string {
  return spec === null
    ? ''
    : `${spec.pluginId}:${spec.pluginVersion}:${spec.baseUrl ?? ''}`
}

/**
 * 将运行态诊断状态映射为舞台状态徽标文案与配色意图。
 * @param diag 插件诊断状态
 */
export function diagnosticStatusBadge(
  diag: EffectPluginDiagnostic | null,
): { label: string; intent: DtIntent } | null {
  if (diag?.status === 'active') return { label: '运行中', intent: 'success' }
  if (diag?.status === 'loading') return { label: '加载中', intent: 'info' }
  if (diag?.status === 'error') return { label: '渲染异常', intent: 'danger' }
  return null
}

/**
 * 采集当前舞台相机位置、观察目标与视场角快照。
 * @param scene 当前舞台场景
 */
export function captureStageCameraSnapshot(scene: SceneCore | null): {
  position: [number, number, number]
  target: [number, number, number]
  fov: number
} | null {
  if (scene === null) return null
  /**
   * 将数值四舍五入保留两位小数。
   * @param v 原始坐标数值
   */
  const r = (v: number): number => Math.round(v * 100) / 100
  return {
    position: [
      r(scene.camera.position.x),
      r(scene.camera.position.y),
      r(scene.camera.position.z),
    ],
    target: [
      r(scene.controls.target.x),
      r(scene.controls.target.y),
      r(scene.controls.target.z),
    ],
    fov: Math.round(scene.camera.fov),
  }
}

/**
 * 将推荐视角预设应用到当前舞台相机。
 * @param scene 当前舞台场景
 * @param preset 目标相机视角预设
 */
export function applyStageCameraPreset(
  scene: SceneCore | null,
  preset: {
    position: readonly [number, number, number]
    target: readonly [number, number, number]
    fov: number
  },
): void {
  if (scene === null) return
  scene.camera.position.set(
    preset.position[0],
    preset.position[1],
    preset.position[2],
  )
  scene.controls.target.set(
    preset.target[0],
    preset.target[1],
    preset.target[2],
  )
  scene.camera.fov = preset.fov
  scene.camera.updateProjectionMatrix()
  scene.controls.update()
}
