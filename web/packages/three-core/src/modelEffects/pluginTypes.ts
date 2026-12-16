/**
 * @fileoverview 三维特效插件运行时契约、受控 Three.js 子集与资源追踪器。
 */
import type {
  EffectPluginRuntime,
  EffectPluginSource,
  ModelEffectV2PluginFileStamp,
} from '@dt/contracts'
import * as THREE from 'three'

export interface DisposableResource {
  dispose(): void
}

/** 受控 Three.js API 子集：不暴露网络加载器，防止插件绕过主机拉取外部资源。 */
export const SAFE_THREE_API = Object.freeze({
  AdditiveBlending: THREE.AdditiveBlending,
  BackSide: THREE.BackSide,
  BoxGeometry: THREE.BoxGeometry,
  BufferAttribute: THREE.BufferAttribute,
  BufferGeometry: THREE.BufferGeometry,
  CanvasTexture: THREE.CanvasTexture,
  CatmullRomCurve3: THREE.CatmullRomCurve3,
  CircleGeometry: THREE.CircleGeometry,
  Color: THREE.Color,
  ConeGeometry: THREE.ConeGeometry,
  CylinderGeometry: THREE.CylinderGeometry,
  DoubleSide: THREE.DoubleSide,
  EdgesGeometry: THREE.EdgesGeometry,
  Euler: THREE.Euler,
  Float32BufferAttribute: THREE.Float32BufferAttribute,
  FrontSide: THREE.FrontSide,
  Group: THREE.Group,
  IcosahedronGeometry: THREE.IcosahedronGeometry,
  InstancedMesh: THREE.InstancedMesh,
  Line: THREE.Line,
  LineBasicMaterial: THREE.LineBasicMaterial,
  LineSegments: THREE.LineSegments,
  MathUtils: THREE.MathUtils,
  Matrix4: THREE.Matrix4,
  Mesh: THREE.Mesh,
  MeshBasicMaterial: THREE.MeshBasicMaterial,
  MeshStandardMaterial: THREE.MeshStandardMaterial,
  NormalBlending: THREE.NormalBlending,
  Object3D: THREE.Object3D,
  PlaneGeometry: THREE.PlaneGeometry,
  PointLight: THREE.PointLight,
  Points: THREE.Points,
  PointsMaterial: THREE.PointsMaterial,
  Quaternion: THREE.Quaternion,
  RingGeometry: THREE.RingGeometry,
  ShaderMaterial: THREE.ShaderMaterial,
  SphereGeometry: THREE.SphereGeometry,
  Sprite: THREE.Sprite,
  SpriteMaterial: THREE.SpriteMaterial,
  TorusGeometry: THREE.TorusGeometry,
  TubeGeometry: THREE.TubeGeometry,
  Vector2: THREE.Vector2,
  Vector3: THREE.Vector3,
})

export type SafeThreeApi = typeof SAFE_THREE_API

/** 模型特效 v2 中的单个插件实例规格。 */
export interface EffectPluginInstanceSpec {
  readonly key: string
  readonly label: string
  readonly pluginId: string
  readonly pluginSlug: string
  readonly pluginVersion: string
  readonly runtime: EffectPluginRuntime
  readonly entryFile: string
  readonly checksum: string
  readonly source: EffectPluginSource
  readonly defaultEnabled: boolean
  readonly config: Readonly<Record<string, unknown>>
  readonly files: readonly ModelEffectV2PluginFileStamp[]
  /** 仅素材库草稿试演时提供（指向受保护 /files/ 端点）；正式运行走宿主公开前缀。 */
  readonly baseUrl?: string
}

/** 传给插件每帧 `update(ctx, frame)` 的状态。 */
export interface EffectFrameState {
  readonly dt: number
  readonly elapsed: number
  readonly worldScale: number
  readonly motionScale: number
  readonly readVar: (this: void, key: string) => number
}

/** 传给插件 `mount / update / applyConfig / dispose` 的受控上下文。 */
export interface EffectPluginContext {
  readonly THREE: SafeThreeApi
  readonly root: THREE.Group
  readonly modelRoot: THREE.Object3D
  readonly config: Readonly<Record<string, unknown>>
  readonly worldScale: number
  readonly readVar: (this: void, key: string) => number
  findNode(name: string): THREE.Object3D | null
  findMaterials(name: string): readonly THREE.MeshStandardMaterial[]
  track<T extends DisposableResource>(resource: T): T
  loadAssetText(relPath: string): Promise<string>
  loadAssetBlobUrl(relPath: string): Promise<string>
}

/** 任意运行态插件（builtin / declarative / shader / esm）统一的实例接口。 */
export interface EffectPluginRuntimeInstance {
  mount(ctx: EffectPluginContext): void | Promise<void>
  update?(ctx: EffectPluginContext, frame: EffectFrameState): void
  applyConfig?(
    ctx: EffectPluginContext,
    nextConfig: Readonly<Record<string, unknown>>,
  ): void | Promise<void>
  /** 可选显隐钩子：直接修改 modelRoot 材质的插件（如 X-Ray）靠它响应开关切换。 */
  setVisible?(visible: boolean): void
  dispose?(ctx: EffectPluginContext): void
}

export type EffectPluginRunStatus =
  'idle' | 'loading' | 'active' | 'disabled' | 'error'

export interface EffectPluginDiagnostic {
  readonly key: string
  readonly slug: string
  readonly status: EffectPluginRunStatus
  readonly error?: string
}

/** 自动追踪插件创建的几何/材质/纹理/ObjectURL，并在卸载时统一回收。 */
export class ResourceTracker {
  private readonly resources = new Set<DisposableResource>()
  private readonly blobUrls = new Set<string>()

  track<T extends DisposableResource>(resource: T): T {
    this.resources.add(resource)
    return resource
  }

  trackBlobUrl(url: string): string {
    this.blobUrls.add(url)
    return url
  }

  dispose(root?: THREE.Group): void {
    if (root !== undefined) disposeGroupChildren(root)
    for (const res of this.resources) {
      try {
        res.dispose()
      } catch {
        // 单个资源重复释放不阻塞清理链
      }
    }
    this.resources.clear()
    for (const url of this.blobUrls) {
      URL.revokeObjectURL(url)
    }
    this.blobUrls.clear()
  }
}

function disposeMaterialItem(mat: unknown): void {
  if (mat instanceof THREE.Material) mat.dispose()
}

function disposeGeometry(geom: unknown): void {
  if (geom instanceof THREE.BufferGeometry) geom.dispose()
}

function disposeGroupChildren(group: THREE.Group): void {
  group.traverse((obj) => {
    if (obj === group) return
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
      disposeGeometry(obj.geometry)
      const mats: unknown[] = Array.isArray(obj.material)
        ? obj.material
        : [obj.material]
      for (const m of mats) disposeMaterialItem(m)
      return
    }
    if (obj instanceof THREE.Line || obj instanceof THREE.Sprite) {
      if (obj instanceof THREE.Line) disposeGeometry(obj.geometry)
      disposeMaterialItem(obj.material)
    }
  })
  group.clear()
}

export function isStandardMaterial(
  mat: unknown,
): mat is THREE.MeshStandardMaterial {
  return (
    mat instanceof THREE.Material &&
    'isMeshStandardMaterial' in mat &&
    mat.isMeshStandardMaterial === true
  )
}

/** 扫描模型根上的全部命名节点与标准材质名称（供素材库可视化配置下拉选择）。 */
export interface ModelStructureSnapshot {
  readonly nodeNames: readonly string[]
  readonly materialNames: readonly string[]
}

export function inspectModelStructure(
  root: THREE.Object3D | null,
): ModelStructureSnapshot {
  if (root === null) return { nodeNames: [], materialNames: [] }
  const nodes = new Set<string>()
  const materials = new Set<string>()
  root.traverse((obj) => {
    const name = obj.name.trim()
    if (name !== '' && !name.startsWith('model-effect-')) nodes.add(name)
    if (!(obj instanceof THREE.Mesh)) return
    const raw: unknown = obj.material
    const list: unknown[] = Array.isArray(raw) ? raw : [raw]
    for (const mat of list) {
      if (mat instanceof THREE.Material && mat.name.trim() !== '') {
        materials.add(mat.name.trim())
      }
    }
  })
  return {
    nodeNames: [...nodes].sort(),
    materialNames: [...materials].sort(),
  }
}
