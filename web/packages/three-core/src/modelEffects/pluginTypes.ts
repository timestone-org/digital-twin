/** @fileoverview 三维特效插件运行时契约、受控三维接口子集与资源追踪器。 */
import type {
  EffectPluginRuntime,
  EffectPluginSource,
  ModelEffectV2PluginFileStamp,
} from '@dt/contracts'
import * as THREE from 'three'

/** 可释放资源通用接口。 */
export interface DisposableResource {
  /** 释放资源占用的底层对象。 */
  dispose(): void
}

// 开放给插件的受控 Three.js 接口子集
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

/** 受控三维接口子集类型。 */
export type SafeThreeApi = typeof SAFE_THREE_API

/** 模型特效方案中的单个插件实例规格。 */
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
  // 可选草稿预览资源基地址
  readonly baseUrl?: string
}

/** 每帧传递给插件更新钩子的状态快照。 */
export interface EffectFrameState {
  readonly dt: number
  readonly elapsed: number
  readonly worldScale: number
  readonly motionScale: number
  readonly readVar: (this: void, key: string) => number
}

/** 传递给插件生命周期钩子的受控运行上下文。 */
export interface EffectPluginContext {
  readonly THREE: SafeThreeApi
  readonly root: THREE.Group
  readonly modelRoot: THREE.Object3D
  readonly config: Readonly<Record<string, unknown>>
  readonly worldScale: number
  readonly readVar: (this: void, key: string) => number
  /**
   * 按名称查找模型节点。
   * @param name 目标节点名称
   */
  findNode(name: string): THREE.Object3D | null
  /**
   * 按名称查找模型标准材质列表。
   * @param name 目标材质名称
   */
  findMaterials(name: string): readonly THREE.MeshStandardMaterial[]
  /**
   * 登记需随插件销毁自动释放的资源。
   * @param resource 待托管资源对象
   */
  track<T extends DisposableResource>(resource: T): T
  /**
   * 读取插件包内文本资源内容。
   * @param relPath 包内相对路径
   */
  loadAssetText(relPath: string): Promise<string>
  /**
   * 读取插件包内资源并返回受托管的对象地址。
   * @param relPath 包内相对路径
   */
  loadAssetBlobUrl(relPath: string): Promise<string>
}

/** 运行态特效插件统一实例接口。 */
export interface EffectPluginRuntimeInstance {
  /**
   * 挂载插件并初始化场景对象。
   * @param ctx 插件运行上下文
   */
  mount(ctx: EffectPluginContext): void | Promise<void>
  /**
   * 推进插件每帧状态更新。
   * @param ctx 插件运行上下文
   * @param frame 帧状态快照
   */
  update?(ctx: EffectPluginContext, frame: EffectFrameState): void
  /**
   * 热更新插件配置。
   * @param ctx 插件运行上下文
   * @param nextConfig 最新配置对象
   */
  applyConfig?(
    ctx: EffectPluginContext,
    nextConfig: Readonly<Record<string, unknown>>,
  ): void | Promise<void>
  /**
   * 切换插件显隐状态。
   * @param visible 是否可见
   */
  setVisible?(visible: boolean): void
  /**
   * 销毁插件并清理自有资源。
   * @param ctx 插件运行上下文
   */
  dispose?(ctx: EffectPluginContext): void
}

/** 插件实例运行状态枚举联合。 */
export type EffectPluginRunStatus =
  'idle' | 'loading' | 'active' | 'disabled' | 'error'

/** 插件实例诊断信息快照。 */
export interface EffectPluginDiagnostic {
  readonly key: string
  readonly slug: string
  readonly status: EffectPluginRunStatus
  readonly error?: string
}

/** 追踪插件创建的资源与对象地址，并在销毁时统一回收。 */
export class ResourceTracker {
  private readonly resources = new Set<DisposableResource>()
  private readonly blobUrls = new Set<string>()

  /**
   * 登记可释放资源以便统一回收。
   * @param resource 待登记资源
   */
  track<T extends DisposableResource>(resource: T): T {
    this.resources.add(resource)
    return resource
  }

  /**
   * 登记对象地址以便统一撤销。
   * @param url 对象地址字符串
   */
  trackBlobUrl(url: string): string {
    this.blobUrls.add(url)
    return url
  }

  /**
   * 销毁已登记资源、撤销对象地址并可选清理容器子节点。
   * @param root 可选待清理容器对象
   */
  dispose(root?: THREE.Group): void {
    if (root !== undefined) disposeGroupChildren(root)
    for (const res of this.resources) {
      try {
        res.dispose()
        // eslint-disable-next-line no-empty
      } catch {}
    }
    this.resources.clear()
    for (const url of this.blobUrls) {
      URL.revokeObjectURL(url)
    }
    this.blobUrls.clear()
  }
}

/**
 * 若对象为材质则执行销毁。
 * @param mat 待销毁对象
 */
function disposeMaterialItem(mat: unknown): void {
  if (mat instanceof THREE.Material) mat.dispose()
}

/**
 * 若对象为缓冲几何体则执行销毁。
 * @param geom 待销毁对象
 */
function disposeGeometry(geom: unknown): void {
  if (geom instanceof THREE.BufferGeometry) geom.dispose()
}

/**
 * 遍历并销毁容器下所有子节点的几何体与材质。
 * @param group 目标容器对象
 */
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

/**
 * 判断对象是否为标准金属粗糙度材质。
 * @param mat 待检测材质对象
 */
export function isStandardMaterial(
  mat: unknown,
): mat is THREE.MeshStandardMaterial {
  return (
    mat instanceof THREE.Material &&
    'isMeshStandardMaterial' in mat &&
    mat.isMeshStandardMaterial === true
  )
}

/** 模型节点名称与标准材质名称扫描结果。 */
export interface ModelStructureSnapshot {
  readonly nodeNames: readonly string[]
  readonly materialNames: readonly string[]
}

/**
 * 扫描模型根节点下的全部命名节点与标准材质名称。
 * @param root 模型根节点
 */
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
