/** @fileoverview 模型特效异步装载宿主，负责按需加载、切换与销毁模型特效运行时。 */
import type { TwinModelEffect, TwinModelEffectValues } from '@dt/twin-config'
import type * as THREE from 'three'

import { resolveTwinModelEffectUrl } from '../host'
import type { StageCoordTransform } from './pluginRunner'
import type { EffectPluginDiagnostic } from './pluginTypes'
import type {
  EffectActiveScenario,
  ModelEffectRuntime,
  ModelEffectUserOverrides,
} from './runtime'
import type { ModelEffectPackage } from './schema'

/** 模型特效宿主状态回调钩子。 */
export interface ModelEffectHostHooks {
  /** 诊断信息列表变更回调。 */
  onDiagnosticsChange?: (diagnostics: readonly EffectPluginDiagnostic[]) => void
  /** 错误消息变更回调。 */
  onError?: (message: string | null) => void
}

/** 管理模型特效包的拉取、挂载、状态同步与销毁生命周期。 */
export class ModelEffectHost {
  private runtime: ModelEffectRuntime | null = null
  private modelRoot: THREE.Object3D | null = null
  private loadedUrl = ''
  private seq = 0
  private abort: AbortController | null = null
  private lastConfig: TwinModelEffect | null = null
  private lastValues: TwinModelEffectValues | undefined = undefined
  private overrides: ModelEffectUserOverrides = {}
  private lastScenarioKey = ''

  /**
   * 初始化模型特效宿主并注册状态回调。
   * @param onPackageChange 特效包变更回调
   * @param onScenarioChange 自动工况变更回调
   * @param hooks 诊断与错误回调集合
   */
  constructor(
    private readonly onPackageChange?: (pkg: ModelEffectPackage | null) => void,
    private readonly onScenarioChange?: (
      scenario: EffectActiveScenario | null,
    ) => void,
    private readonly hooks?: ModelEffectHostHooks,
  ) {}

  /** 当前已加载并生效的特效包定义。 */
  currentPackage(): ModelEffectPackage | null {
    return this.runtime?.pkg ?? null
  }

  /** 当前实时变量匹配的自动工况。 */
  currentScenario(): EffectActiveScenario | null {
    return this.runtime?.activeScenario() ?? null
  }

  /** 当前 v2 插件实例的运行诊断快照。 */
  currentDiagnostics(): readonly EffectPluginDiagnostic[] {
    return this.runtime?.pluginDiagnostics() ?? []
  }

  /** 若自动工况发生变化则触发回调通知。 */
  private emitScenarioIfChanged(): void {
    const cur = this.runtime?.activeScenario() ?? null
    const nextKey = cur?.key ?? ''
    if (nextKey === this.lastScenarioKey) return
    this.lastScenarioKey = nextKey
    this.onScenarioChange?.(cur)
  }

  /** 模型变化或卸载前先释放旧特效并作废在途请求。 */
  clear(): void {
    this.seq += 1
    this.abort?.abort()
    this.abort = null
    this.loadedUrl = ''
    this.lastScenarioKey = ''
    this.runtime?.dispose()
    this.runtime = null
    this.onPackageChange?.(null)
    this.onScenarioChange?.(null)
    this.hooks?.onDiagnosticsChange?.([])
    this.hooks?.onError?.(null)
  }

  /** 清理当前运行中的特效并在已激活时重置宿主状态。 */
  private resetIfActive(): void {
    if (this.loadedUrl !== '' || this.runtime !== null) this.clear()
  }

  /**
   * 同步模型节点、特效配置与实时变量状态。
   * @param modelRoot 模型根节点
   * @param assetRef 资源引用标识
   * @param config 模型特效配置
   * @param values 实时变量键值表
   * @param overrides 用户手动覆盖项
   */
  sync(
    modelRoot: THREE.Object3D | null,
    assetRef: string,
    config: TwinModelEffect,
    values: TwinModelEffectValues | undefined,
    overrides: ModelEffectUserOverrides = this.overrides,
  ): void {
    this.lastConfig = config
    this.lastValues = values
    this.overrides = overrides
    if (modelRoot !== this.modelRoot) {
      this.clear()
      this.modelRoot = modelRoot
    }
    const url =
      modelRoot !== null && config.enabled && config.effectId !== ''
        ? resolveTwinModelEffectUrl(assetRef, config.effectId)
        : ''
    if (url === '') return this.resetIfActive()
    if (url === this.loadedUrl) {
      this.runtime?.applyState(config, values, overrides)
      this.emitScenarioIfChanged()
      return
    }
    if (modelRoot !== null) void this.fetchAndMount(url, modelRoot)
  }

  /**
   * 按指定地址直接拉取并挂载特效包。
   * @param modelRoot 模型根节点
   * @param url 特效包地址
   * @param config 模型特效配置
   * @param overrides 用户手动覆盖项
   */
  loadFromUrl(
    modelRoot: THREE.Object3D | null,
    url: string,
    config: TwinModelEffect,
    overrides: ModelEffectUserOverrides = {},
  ): void {
    this.lastConfig = config
    this.lastValues = undefined
    this.overrides = overrides
    if (modelRoot !== this.modelRoot) {
      this.clear()
      this.modelRoot = modelRoot
    }
    if (modelRoot === null || url.trim() === '') {
      this.clear()
      return
    }
    if (url === this.loadedUrl) {
      this.runtime?.applyState(config, undefined, overrides)
      this.emitScenarioIfChanged()
      return
    }
    void this.fetchAndMount(url, modelRoot)
  }

  /**
   * 终止失效运行时并上报错误信息。
   * @param message 错误说明
   */
  private failRuntime(message: string): void {
    this.loadedUrl = ''
    this.lastScenarioKey = ''
    this.runtime?.dispose()
    this.runtime = null
    this.onPackageChange?.(null)
    this.onScenarioChange?.(null)
    this.hooks?.onDiagnosticsChange?.([])
    this.hooks?.onError?.(message)
  }

  /**
   * 从内存定义对象直接解析并挂载特效包。
   * @param modelRoot 模型根节点
   * @param rawDefinition 原始特效包定义
   * @param config 模型特效配置
   * @param overrides 用户手动覆盖项
   */
  async loadFromDefinition(
    modelRoot: THREE.Object3D | null,
    rawDefinition: unknown,
    config: TwinModelEffect,
    overrides: ModelEffectUserOverrides = {},
  ): Promise<void> {
    this.lastConfig = config
    this.lastValues = undefined
    this.overrides = overrides
    if (modelRoot !== this.modelRoot) {
      this.clear()
      this.modelRoot = modelRoot
    }
    if (modelRoot === null) {
      this.clear()
      return
    }
    const mine = ++this.seq
    this.abort?.abort()
    this.abort = null
    this.loadedUrl = '__inline__'
    try {
      const [{ ModelEffectRuntime }, { parseModelEffectPackage }] =
        await Promise.all([import('./runtime'), import('./schema')])
      if (mine !== this.seq || modelRoot !== this.modelRoot) return
      const pkg = parseModelEffectPackage(rawDefinition)
      this.mountPackage(ModelEffectRuntime, modelRoot, pkg)
    } catch (caught) {
      if (mine === this.seq) {
        this.failRuntime(
          caught instanceof Error ? caught.message : '加载模型特效失败',
        )
      }
    }
  }

  /**
   * 异步拉取远程特效包并挂载到目标模型。
   * @param url 特效包地址
   * @param modelRoot 模型根节点
   */
  private async fetchAndMount(
    url: string,
    modelRoot: THREE.Object3D,
  ): Promise<void> {
    const mine = ++this.seq
    this.abort?.abort()
    const controller = new AbortController()
    this.abort = controller
    this.loadedUrl = url
    try {
      const [response, { ModelEffectRuntime }, { parseModelEffectPackage }] =
        await Promise.all([
          fetch(url, { signal: controller.signal }),
          import('./runtime'),
          import('./schema'),
        ])
      if (!response.ok) {
        if (mine === this.seq) {
          this.loadedUrl = ''
          this.hooks?.onError?.(`加载模型特效失败（HTTP ${response.status}）`)
        }
        return
      }
      const json: unknown = await response.json()
      if (mine !== this.seq || modelRoot !== this.modelRoot) return
      const pkg = parseModelEffectPackage(json)
      this.mountPackage(ModelEffectRuntime, modelRoot, pkg)
    } catch (caught) {
      if (mine === this.seq) {
        this.loadedUrl = ''
        if (!controller.signal.aborted) {
          this.hooks?.onError?.(
            caught instanceof Error ? caught.message : '加载模型特效失败',
          )
        }
      }
    }
  }

  /**
   * 使用解析后的特效包创建并绑定新的运行时实例。
   * @param RuntimeCtor 运行时构造器
   * @param modelRoot 模型根节点
   * @param pkg 特效包定义
   */
  private mountPackage(
    RuntimeCtor: typeof ModelEffectRuntime,
    modelRoot: THREE.Object3D,
    pkg: ModelEffectPackage,
  ): void {
    this.runtime?.dispose()
    let next: ModelEffectRuntime | null = null
    next = new RuntimeCtor(pkg, modelRoot, () => {
      if (next !== null && this.runtime === next) {
        this.hooks?.onDiagnosticsChange?.(next.pluginDiagnostics())
      }
    })
    if (this.lastConfig !== null) {
      next.applyState(this.lastConfig, this.lastValues, this.overrides)
    }
    this.runtime = next
    this.hooks?.onError?.(null)
    this.onPackageChange?.(pkg)
    this.hooks?.onDiagnosticsChange?.(next.pluginDiagnostics())
    const initial = next.activeScenario()
    this.lastScenarioKey = initial?.key ?? ''
    this.onScenarioChange?.(initial)
  }

  /**
   * 更新整套特效坐标容器的变换参数。
   * @param ct 坐标变换参数
   */
  setCoordTransform(ct: StageCoordTransform): void {
    this.runtime?.setCoordTransform(ct)
  }

  /**
   * 热更新指定插件槽位的配置。
   * @param slotKey 插件槽位键名
   * @param config 新配置对象
   */
  applySlotConfig(
    slotKey: string,
    config: Readonly<Record<string, unknown>>,
  ): boolean {
    return this.runtime?.applyPluginConfig(slotKey, config) ?? false
  }

  /**
   * 切换指定插件槽位的可见状态。
   * @param slotKey 插件槽位键名
   * @param visible 是否可见
   */
  setSlotVisible(slotKey: string, visible: boolean): boolean {
    return this.runtime?.setSlotVisible(slotKey, visible) ?? false
  }

  /**
   * 更新运行态变量值或本地覆盖项。
   * @param values 实时变量键值表
   * @param overrides 用户手动覆盖项
   */
  setValues(
    values: TwinModelEffectValues | undefined,
    overrides?: ModelEffectUserOverrides,
  ): void {
    this.lastValues = values
    if (overrides !== undefined) this.overrides = overrides
    if (this.lastConfig !== null) {
      this.runtime?.applyState(this.lastConfig, values, this.overrides)
      this.emitScenarioIfChanged()
    }
  }

  /**
   * 推进当前特效运行时的一帧动画。
   * @param deltaS 帧间隔秒数
   */
  update(deltaS: number): void {
    this.runtime?.update(deltaS)
    this.emitScenarioIfChanged()
  }

  /** 释放宿主资源并解除模型引用。 */
  dispose(): void {
    this.clear()
    this.modelRoot = null
  }
}
