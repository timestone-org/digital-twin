/**
 * @fileoverview 统一特效舞台的辅助几何（坐标轴/包围盒）管理、模型装载与干净截图助手。
 */
import type { DtIntent, EffectPluginPreviewSpec } from '@dt/contracts'
import {
  SAFE_THREE_API,
  buildPreviewStageModel,
  captureSnapshotDataUrl,
  frameObject,
  loadTwinModel,
  type DisposableResource,
  type EffectPluginDiagnostic,
  type EffectPluginInstanceSpec,
  type SceneCore,
  type TwinModelAsset,
} from '@dt/three-core'
import { DEFAULT_MODEL_EFFECT } from '@dt/twin-config'

interface HelperNode {
  visible: boolean
  removeFromParent(): void
  position: { set(x: number, y: number, z: number): void }
}

export interface StageHelpersState {
  axes: HelperNode | null
  axesDisposables: DisposableResource[]
  bbox: HelperNode | null
  bboxDisposables: DisposableResource[]
}

interface WorldBounds {
  minX: number
  minY: number
  minZ: number
  maxX: number
  maxY: number
  maxZ: number
}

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

function disposeHelperEntry(
  node: HelperNode | null,
  disposables: DisposableResource[],
): void {
  if (node !== null) node.removeFromParent()
  for (const res of disposables) res.dispose()
  disposables.length = 0
}

/** 销毁当前挂载的坐标轴与包围盒辅助对象并释放 GPU 资源。 */
export function disposeStageHelpers(state: StageHelpersState): void {
  disposeHelperEntry(state.axes, state.axesDisposables)
  state.axes = null
  disposeHelperEntry(state.bbox, state.bboxDisposables)
  state.bbox = null
}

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

/** 按开关状态在场景根上重建坐标轴与包围盒辅助线。 */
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

/** 暂时隐藏辅助线并截取 16:9 封面 Data URL，完成后立即恢复辅助线可见性。 */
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

/** 根据模式与配置构造 ModelEffectHost 所需参数与本地覆盖。 */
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

/** 加载真实模型原件或构建单插件预览几何舞台。 */
export async function resolveStageModelRoot(
  modelUrl: string | undefined,
  previewSpec: EffectPluginPreviewSpec | undefined,
  signal: AbortSignal,
): Promise<TwinModelAsset['root'] | null> {
  const url = modelUrl?.trim() ?? ''
  if (url === '') {
    return buildPreviewStageModel(
      previewSpec?.stageGeometry ?? 'box',
      previewSpec?.stageSize ?? [2.4, 2.0, 2.0],
    )
  }
  const loaded = await loadTwinModel(url, { signal })
  return signal.aborted ? null : loaded.root
}

/** 按预览相机规格或自动包围盒框住当前舞台模型。 */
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

/** 计算单插件实例的身份键（用于判断是否需要重新挂载）。 */
export function singleSpecIdentity(
  spec: EffectPluginInstanceSpec | null,
): string {
  return spec === null
    ? ''
    : `${spec.pluginId}:${spec.pluginVersion}:${spec.baseUrl ?? ''}`
}

/** 将运行态诊断状态映射为舞台 HUD 标签文案与语义配色。 */
export function diagnosticStatusBadge(
  diag: EffectPluginDiagnostic | null,
): { label: string; intent: DtIntent } | null {
  if (diag?.status === 'active') return { label: '运行中', intent: 'success' }
  if (diag?.status === 'loading') return { label: '加载中', intent: 'info' }
  if (diag?.status === 'error') return { label: '渲染异常', intent: 'danger' }
  return null
}

/** 采集当前舞台相机坐标与视场角，用于沉淀 v2 推荐视角。 */
export function captureStageCameraSnapshot(scene: SceneCore | null): {
  position: [number, number, number]
  target: [number, number, number]
  fov: number
} | null {
  if (scene === null) return null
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

/** 将 v2 推荐视角应用到当前舞台相机。 */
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
