/** @fileoverview 单个插件实例的生命周期运行器与素材库单插件实时试演宿主。 */
import type { EffectPluginStageGeometry } from '@dt/contracts'
import * as THREE from 'three'

import {
  createBuiltinPluginInstance,
  loadDeclarativeTemplatePlugin,
  resolveBuiltinTargetKind,
} from './builtinPluginRuntime'
import { loadEsmPlugin } from './esmPluginRuntime'
import { createPluginAssetLoader } from './pluginFiles'
import {
  SAFE_THREE_API,
  ResourceTracker,
  isStandardMaterial,
  type EffectFrameState,
  type EffectPluginContext,
  type EffectPluginDiagnostic,
  type EffectPluginInstanceSpec,
  type EffectPluginRunStatus,
  type EffectPluginRuntimeInstance,
} from './pluginTypes'
import { loadShaderPlugin } from './shaderPluginRuntime'
import type { ModelThemeController } from './themeController'

/**
 * 在模型子树中按名称查找首个匹配节点。
 * @param modelRoot 模型根节点
 * @param name 目标节点名称
 */
function findNodeByName(
  modelRoot: THREE.Object3D,
  name: string,
): THREE.Object3D | null {
  const wanted = name.trim()
  if (wanted === '') return null
  let hit: THREE.Object3D | null = null
  modelRoot.traverse((obj) => {
    if (hit === null && obj.name === wanted) hit = obj
  })
  return hit
}

/**
 * 在模型子树中按名称收集所有匹配的标准材质。
 * @param modelRoot 模型根节点
 * @param name 目标材质名称
 */
function findMaterialsByName(
  modelRoot: THREE.Object3D,
  name: string,
): readonly THREE.MeshStandardMaterial[] {
  const wanted = name.trim()
  if (wanted === '') return []
  const out: THREE.MeshStandardMaterial[] = []
  modelRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return
    const raw: unknown = obj.material
    const list: unknown[] = Array.isArray(raw) ? raw : [raw]
    for (const mat of list) {
      if (
        isStandardMaterial(mat) &&
        mat.name.trim() === wanted &&
        !out.includes(mat)
      ) {
        out.push(mat)
      }
    }
  })
  return out
}

/**
 * 构造传递给插件实例的受控运行上下文。
 * @param spec 插件实例规范
 * @param root 插件挂载根节点
 * @param modelRoot 模型根节点
 * @param tracker 资源回收跟踪器
 * @param opts 上下文运行时访问器与网络选项
 */
function buildContext(
  spec: EffectPluginInstanceSpec,
  root: THREE.Group,
  modelRoot: THREE.Object3D,
  tracker: ResourceTracker,
  opts: {
    getConfig: () => Readonly<Record<string, unknown>>
    readVar: (key: string) => number
    getWorldScale: () => number
    signal: AbortSignal
    fetchHeaders?: Readonly<Record<string, string>>
  },
): EffectPluginContext {
  const loader = createPluginAssetLoader(spec, tracker, opts.fetchHeaders)
  return {
    THREE: SAFE_THREE_API,
    root,
    modelRoot,
    /** 获取插件当前生效配置。 */
    get config() {
      return opts.getConfig()
    },
    /** 获取目标模型当前世界缩放系数。 */
    get worldScale() {
      return opts.getWorldScale()
    },
    readVar: opts.readVar,
    findNode: (name) => findNodeByName(modelRoot, name),
    findMaterials: (name) => findMaterialsByName(modelRoot, name),
    track: (resource) => tracker.track(resource),
    loadAssetText: (relPath) => loader.loadText(relPath, opts.signal),
    loadAssetBlobUrl: (relPath) => loader.loadBlobUrl(relPath, opts.signal),
  }
}

/**
 * 根据插件运行类型加载并构造对应的插件运行时实例。
 * @param spec 插件实例规范
 * @param ctx 插件运行上下文
 * @param onTrip 插件异常保护触发回调
 * @param sharedThemeCtrl 共享主题控制器
 */
async function resolveRuntimeInstance(
  spec: EffectPluginInstanceSpec,
  ctx: EffectPluginContext,
  onTrip: (message: string) => void,
  sharedThemeCtrl?: ModelThemeController,
): Promise<EffectPluginRuntimeInstance> {
  if (spec.runtime === 'shader') {
    return loadShaderPlugin(ctx, spec.entryFile || 'shader.json')
  }
  if (spec.runtime === 'esm') {
    return loadEsmPlugin(ctx, spec.entryFile || 'entry.mjs', onTrip)
  }
  const builtin = resolveBuiltinTargetKind(spec.pluginSlug, spec.entryFile)
  if (builtin !== null) {
    return createBuiltinPluginInstance(builtin, {}, sharedThemeCtrl)
  }
  return loadDeclarativeTemplatePlugin(
    ctx,
    spec.entryFile || 'template.json',
    sharedThemeCtrl,
  )
}

/** 单个插件实例运行器的初始化选项。 */
export interface PluginRunnerOptions {
  readonly spec: EffectPluginInstanceSpec
  readonly modelRoot: THREE.Object3D
  readonly readVar: (key: string) => number
  readonly getWorldScale: () => number
  readonly fetchHeaders?: Readonly<Record<string, string>>
  readonly onStatusChange?: (diag: EffectPluginDiagnostic) => void
  readonly themeCtrl?: ModelThemeController
}

/** 托管单个插件实例的加载、挂载、配置更新、帧推进与资源回收生命周期。 */
export class PluginInstanceRunner {
  readonly group = new THREE.Group()
  readonly spec: EffectPluginInstanceSpec
  private readonly tracker = new ResourceTracker()
  private readonly abort = new AbortController()
  private config: Readonly<Record<string, unknown>>
  private ctx: EffectPluginContext | null = null
  private instance: EffectPluginRuntimeInstance | null = null
  private status: EffectPluginRunStatus = 'idle'
  private errorMessage: string | undefined = undefined
  private tripped = false
  private disposed = false

  /**
   * 初始化插件实例运行器。
   * @param opts 运行器初始化选项
   */
  constructor(private readonly opts: PluginRunnerOptions) {
    this.spec = opts.spec
    this.config = opts.spec.config
    this.group.name = `effect-plugin-${opts.spec.key}`
    this.group.visible = opts.spec.defaultEnabled
  }

  /** 获取当前插件实例的诊断快照。 */
  diagnostic(): EffectPluginDiagnostic {
    const base: EffectPluginDiagnostic = {
      key: this.spec.key,
      slug: this.spec.pluginSlug,
      status: this.status,
    }
    return this.errorMessage !== undefined
      ? { ...base, error: this.errorMessage }
      : base
  }

  /**
   * 更新插件运行状态并通知外部监听者。
   * @param status 最新运行状态
   * @param error 可选错误信息
   */
  private setStatus(status: EffectPluginRunStatus, error?: string): void {
    this.status = status
    this.errorMessage = error
    this.opts.onStatusChange?.(this.diagnostic())
  }

  /** 为当前插件实例创建运行上下文。 */
  private createContext(): EffectPluginContext {
    return buildContext(
      this.spec,
      this.group,
      this.opts.modelRoot,
      this.tracker,
      {
        getConfig: () => this.config,
        readVar: this.opts.readVar,
        getWorldScale: this.opts.getWorldScale,
        signal: this.abort.signal,
        ...(this.opts.fetchHeaders !== undefined
          ? { fetchHeaders: this.opts.fetchHeaders }
          : {}),
      },
    )
  }

  /**
   * 清理已取消挂载过程中创建的插件实例与托管资源。
   * @param inst 已创建的插件实例
   * @param ctx 插件运行上下文
   */
  private cleanupAbortedMount(
    inst: EffectPluginRuntimeInstance,
    ctx: EffectPluginContext,
  ): void {
    try {
      inst.dispose?.(ctx)
      // eslint-disable-next-line no-empty
    } catch {}
    this.tracker.dispose(this.group)
  }

  /** 异步加载并挂载当前插件实例。 */
  async mount(): Promise<void> {
    if (this.disposed) return
    this.tripped = false
    this.setStatus('loading')
    const ctx = this.createContext()
    this.ctx = ctx
    try {
      const inst = await resolveRuntimeInstance(
        this.spec,
        ctx,
        (msg) => {
          this.tripped = true
          this.group.visible = false
          this.tracker.dispose(this.group)
          this.setStatus('error', msg)
        },
        this.opts.themeCtrl,
      )
      if (this.disposed) return this.cleanupAbortedMount(inst, ctx)
      const mountedConfig = this.config
      await inst.mount(ctx)
      if (this.disposed) return this.cleanupAbortedMount(inst, ctx)
      this.instance = inst
      if (!this.group.visible) inst.setVisible?.(false)
      this.setStatus(this.group.visible ? 'active' : 'disabled')
      if (this.config !== mountedConfig) {
        await this.applyConfig(this.config)
      }
    } catch (err) {
      this.tracker.dispose(this.group)
      if (!this.disposed) {
        const msg = err instanceof Error ? err.message : String(err)
        if (this.status !== 'error' || this.errorMessage !== msg) {
          this.setStatus('error', msg)
        }
      }
    }
  }

  /**
   * 应用新的插件配置，不支持热更新时自动重建挂载。
   * @param nextConfig 最新配置对象
   */
  async applyConfig(
    nextConfig: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    this.config = nextConfig
    if (this.disposed || this.ctx === null || this.instance === null) return
    if (this.instance.applyConfig !== undefined) {
      if (this.tripped) return
      try {
        await this.instance.applyConfig(this.ctx, nextConfig)
        if (this.status === 'error' && !this.tripped) {
          this.setStatus(this.group.visible ? 'active' : 'disabled')
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (this.status !== 'error' || this.errorMessage !== msg) {
          this.setStatus('error', msg)
        }
      }
      return
    }
    await this.remountWithCurrentConfig()
  }

  /** 释放当前实例并按最新配置重新挂载。 */
  private async remountWithCurrentConfig(): Promise<void> {
    if (this.ctx === null) return
    this.instance?.dispose?.(this.ctx)
    this.instance = null
    this.tracker.dispose(this.group)
    await this.mount()
  }

  /**
   * 切换插件实例的可见性状态。
   * @param visible 是否可见
   */
  setVisible(visible: boolean): void {
    this.group.visible = visible
    this.instance?.setVisible?.(visible)
    if (this.status === 'active' || this.status === 'disabled') {
      this.setStatus(visible ? 'active' : 'disabled')
    }
  }

  /**
   * 在插件处于激活可见状态时推进一帧更新。
   * @param frame 帧状态快照
   */
  update(frame: EffectFrameState): void {
    if (
      this.disposed ||
      !this.group.visible ||
      this.status !== 'active' ||
      this.ctx === null ||
      this.instance?.update === undefined
    ) {
      return
    }
    this.instance.update(this.ctx, frame)
  }

  /** 销毁插件实例并回收其占用的全部资源。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.abort.abort()
    if (this.ctx !== null) {
      try {
        this.instance?.dispose?.(this.ctx)
        // eslint-disable-next-line no-empty
      } catch {}
    }
    this.instance = null
    this.ctx = null
    this.tracker.dispose(this.group)
    this.group.removeFromParent()
  }
}

/** 特效容器相对于模型的局部坐标变换参数。 */
export interface StageCoordTransform {
  readonly position: readonly [number, number, number]
  readonly rotation: readonly [number, number, number]
  readonly scale: number
}

// 支持的特效锚点预设列表
export const EFFECT_ANCHOR_PRESETS = [
  'bottom',
  'center',
  'top',
  'front',
] as const
/** 特效锚点预设名称。 */
export type EffectAnchorPreset = (typeof EFFECT_ANCHOR_PRESETS)[number]

/**
 * 将局部坐标变换参数应用到指定对象容器。
 * @param group 目标容器对象
 * @param ct 坐标变换参数
 */
function applyStageCoordTransformToGroup(
  group: THREE.Object3D,
  ct: StageCoordTransform,
): void {
  group.position.set(ct.position[0], ct.position[1], ct.position[2])
  group.rotation.set(
    THREE.MathUtils.degToRad(ct.rotation[0]),
    THREE.MathUtils.degToRad(ct.rotation[1]),
    THREE.MathUtils.degToRad(ct.rotation[2]),
  )
  const scale = Number.isFinite(ct.scale) && ct.scale > 0 ? ct.scale : 1
  group.scale.setScalar(scale)
}

/**
 * 根据模型包围盒推算特效自动拟合坐标变换。
 * @param modelRoot 模型根节点
 */
export function computeAutoCoordTransform(
  modelRoot: THREE.Object3D,
): StageCoordTransform {
  modelRoot.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(modelRoot)
  if (box.isEmpty()) {
    return { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }
  }
  const size = new THREE.Vector3()
  const center = new THREE.Vector3()
  box.getSize(size)
  box.getCenter(center)
  const maxDim = Math.max(size.x, size.y, size.z)
  const refHeight = Math.max(size.y, maxDim * 0.25, 0.1)
  /**
   * 将数值四舍五入至两位小数。
   * @param n 待舍入数值
   */
  const round2 = (n: number): number => Math.round(n * 100) / 100
  const scale = maxDim > 8 || maxDim < 0.5 ? round2(refHeight / 2.4) : 1
  return {
    position: [round2(center.x), round2(box.min.y), round2(center.z)],
    rotation: [0, 0, 0],
    scale: Math.max(0.01, scale),
  }
}

/**
 * 校验包围盒及其尺寸和中心坐标是否均为有限数值。
 * @param box 包围盒对象
 * @param size 包围盒尺寸向量
 * @param center 包围盒中心向量
 */
function isFiniteBoxMetrics(
  box: THREE.Box3,
  size: THREE.Vector3,
  center: THREE.Vector3,
): boolean {
  return [
    center.x,
    center.y,
    center.z,
    size.x,
    size.y,
    size.z,
    box.min.y,
    box.max.y,
    box.max.z,
  ].every(Number.isFinite)
}

/**
 * 按模型包围盒锚点预设计算局部坐标变换。
 * @param modelRoot 已挂载的模型根节点
 * @param preset 锚点预设
 * @param currentScale 可选当前缩放系数
 */
export function computeAnchorCoordTransform(
  modelRoot: THREE.Object3D,
  preset: EffectAnchorPreset,
  currentScale?: number,
): StageCoordTransform {
  modelRoot.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(modelRoot)
  if (box.isEmpty()) {
    return { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }
  }
  const size = new THREE.Vector3()
  const center = new THREE.Vector3()
  box.getSize(size)
  box.getCenter(center)
  if (!isFiniteBoxMetrics(box, size, center)) {
    return { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 }
  }
  /**
   * 将数值四舍五入至两位小数。
   * @param n 待舍入数值
   */
  const round2 = (n: number): number => Math.round(n * 100) / 100
  const scale =
    currentScale !== undefined &&
    Number.isFinite(currentScale) &&
    currentScale > 0
      ? currentScale
      : computeAutoCoordTransform(modelRoot).scale
  const x = round2(center.x)
  const positionByPreset: Record<
    EffectAnchorPreset,
    readonly [number, number, number]
  > = {
    bottom: [x, round2(box.min.y), round2(center.z)],
    center: [x, round2(center.y), round2(center.z)],
    top: [x, round2(box.max.y), round2(center.z)],
    front: [x, round2(center.y), round2(box.max.z + size.z * 0.15)],
  }
  return {
    position: positionByPreset[preset],
    rotation: [0, 0, 0],
    scale,
  }
}

/**
 * 构造素材库试演台使用的默认几何体预览模型。
 * @param geometry 舞台几何类型
 * @param size 舞台尺寸三维元组
 */
export function buildPreviewStageModel(
  geometry: EffectPluginStageGeometry,
  size: readonly [number, number, number] = [2.4, 2.0, 2.0],
): THREE.Group {
  const root = new THREE.Group()
  root.name = 'PreviewStageRoot'
  const [w, h, d] = size
  const shellMat = new THREE.MeshStandardMaterial({
    name: 'PreviewShellMaterial',
    color: new THREE.Color('#38bdf8'),
    metalness: 0.35,
    roughness: 0.25,
    transparent: true,
    opacity: geometry === 'grid' ? 0.35 : 0.16,
    depthWrite: false,
  })
  const wireMat = new THREE.LineBasicMaterial({
    color: new THREE.Color('#38bdf8'),
    transparent: true,
    opacity: 0.42,
  })
  if (geometry === 'grid') {
    const padGeom = new THREE.BoxGeometry(
      Math.max(1, w * 0.45),
      Math.max(0.2, h),
      Math.max(1, d * 0.45),
    )
    const pad = new THREE.Mesh(padGeom, shellMat)
    pad.name = 'PreviewStageShell'
    pad.position.set(0, Math.max(0.1, h * 0.5), 0)
    pad.add(new THREE.LineSegments(new THREE.EdgesGeometry(padGeom), wireMat))
    root.add(pad)
    return root
  }
  const geom =
    geometry === 'cylinder'
      ? new THREE.CylinderGeometry(w * 0.5, w * 0.5, h, 36)
      : geometry === 'sphere'
        ? new THREE.SphereGeometry(Math.max(0.4, w * 0.5), 32, 24)
        : new THREE.BoxGeometry(w, h, d)
  const shell = new THREE.Mesh(geom, shellMat)
  shell.name = 'PreviewStageShell'
  shell.position.set(0, h * 0.5, 0)
  shell.renderOrder = 2
  shell.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom, 24), wireMat))
  root.add(shell)

  if (geometry !== 'cylinder') {
    const coreMat = new THREE.MeshStandardMaterial({
      name: 'PreviewCoreMaterial',
      color: new THREE.Color('#164e63'),
      emissive: new THREE.Color('#0891b2'),
      emissiveIntensity: 0.35,
      metalness: 0.7,
      roughness: 0.25,
    })
    const core = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.45, h * 0.45, d * 0.45),
      coreMat,
    )
    core.name = 'PreviewStageCore'
    core.position.set(0, h * 0.5, 0)
    root.add(core)
  }
  return root
}

/** 素材库实时试演单个特效插件的轻量控制器。 */
export class SinglePluginPreviewHost {
  private runner: PluginInstanceRunner | null = null
  private modelRoot: THREE.Object3D | null = null
  private readonly targets = new Map<string, number>()
  private readonly smoothed = new Map<string, number>()
  private readonly tmpScale = new THREE.Vector3(1, 1, 1)
  private elapsedS = 0

  /**
   * 初始化单插件试演控制器。
   * @param onDiagnostic 插件诊断状态回调
   */
  constructor(
    private readonly onDiagnostic?: (diag: EffectPluginDiagnostic) => void,
  ) {}

  /**
   * 更新试演变量目标值。
   * @param values 变量键值表
   */
  setVariables(values: Readonly<Record<string, number>>): void {
    const first = this.targets.size === 0
    for (const [key, val] of Object.entries(values)) {
      if (!Number.isFinite(val)) continue
      this.targets.set(key, val)
      if (first || !this.smoothed.has(key)) this.smoothed.set(key, val)
    }
  }

  /**
   * 在目标模型上挂载指定插件实例并开始试演。
   * @param modelRoot 模型根节点
   * @param spec 插件实例规范
   * @param initialVars 初始变量键值表
   * @param fetchHeaders 可选附加请求头
   * @param coordTransform 可选初始坐标变换
   */
  async mount(
    modelRoot: THREE.Object3D,
    spec: EffectPluginInstanceSpec,
    initialVars: Readonly<Record<string, number>>,
    fetchHeaders?: Readonly<Record<string, string>>,
    coordTransform?: StageCoordTransform,
  ): Promise<void> {
    this.clear()
    this.modelRoot = modelRoot
    this.targets.clear()
    this.smoothed.clear()
    this.setVariables(initialVars)
    const runnerOpts: PluginRunnerOptions = {
      spec,
      modelRoot,
      readVar: (key) => this.smoothed.get(key) ?? this.targets.get(key) ?? 0,
      getWorldScale: () => this.measureWorldScale(),
      ...(fetchHeaders !== undefined ? { fetchHeaders } : {}),
      ...(this.onDiagnostic !== undefined
        ? { onStatusChange: this.onDiagnostic }
        : {}),
    }
    const runner = new PluginInstanceRunner(runnerOpts)
    if (coordTransform !== undefined) {
      applyStageCoordTransformToGroup(runner.group, coordTransform)
    }
    modelRoot.add(runner.group)
    this.runner = runner
    await runner.mount()
  }

  /**
   * 原地更新已挂载插件的局部坐标变换。
   * @param ct 坐标变换参数
   */
  setCoordTransform(ct: StageCoordTransform): void {
    if (this.runner === null) return
    applyStageCoordTransformToGroup(this.runner.group, ct)
  }

  /**
   * 热更新试演插件的配置参数。
   * @param nextConfig 最新配置对象
   */
  async updateConfig(
    nextConfig: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.runner?.applyConfig(nextConfig)
  }

  /**
   * 按帧间隔平滑变量并推进试演插件更新。
   * @param deltaS 帧间隔秒数
   */
  update(deltaS: number): void {
    if (deltaS <= 0 || this.runner === null) return
    const dt = Math.min(0.1, deltaS)
    this.elapsedS += dt
    const alpha = 1 - Math.exp(-dt * 8)
    for (const [key, target] of this.targets) {
      const cur = this.smoothed.get(key) ?? target
      this.smoothed.set(key, cur + (target - cur) * alpha)
    }
    const frame: EffectFrameState = {
      dt,
      elapsed: this.elapsedS,
      worldScale: this.measureWorldScale(),
      motionScale: 1,
      readVar: (key) => this.smoothed.get(key) ?? 0,
    }
    this.runner.update(frame)
  }

  /** 测量目标模型当前世界空间平均缩放系数。 */
  private measureWorldScale(): number {
    if (this.modelRoot === null) return 1
    this.modelRoot.getWorldScale(this.tmpScale)
    return Math.max(
      0.01,
      (Math.abs(this.tmpScale.x) +
        Math.abs(this.tmpScale.y) +
        Math.abs(this.tmpScale.z)) /
        3,
    )
  }

  /** 销毁当前试演插件并清理模型引用。 */
  clear(): void {
    this.runner?.dispose()
    this.runner = null
    this.modelRoot = null
  }

  /** 释放试演控制器资源。 */
  dispose(): void {
    this.clear()
  }
}
