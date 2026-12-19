/**
 * @fileoverview 模型特效异步装载宿主：纯 TS 生命周期托管，仅在特效启用时按需动态加载
 * Three.js 特效运行时，使未启用模型特效的场景不承担特效着色器与粒子包体积。
 */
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

export interface ModelEffectHostHooks {
  onDiagnosticsChange?: (diagnostics: readonly EffectPluginDiagnostic[]) => void
  onError?: (message: string | null) => void
}

/**
 * 异步拉取与生命周期托管器：供运行态场景、编辑视口与素材预览共用。
 * ⚠ 快速切换特效或卸载时通过递增序号 + AbortController 防止晚回来的结果挂到旧模型上。
 */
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

  private resetIfActive(): void {
    if (this.loadedUrl !== '' || this.runtime !== null) this.clear()
  }

  /** 同步模型根、配置与实时变量；URL 变化时异步拉取特效 JSON 并按需装载运行时。 */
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

  /** 按明确 URL 直接挂载特效包（素材详情页预览专用）。 */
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

  /** 直接从内存 JSON 定义挂载特效包（素材库可视化编辑器实时预览专用）。 */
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

  /** 就地更新整套特效坐标容器的变换。 */
  setCoordTransform(ct: StageCoordTransform): void {
    this.runtime?.setCoordTransform(ct)
  }

  /** 就地热更新指定插件槽位配置；运行时未就绪或槽位缺失返回 false。 */
  applySlotConfig(
    slotKey: string,
    config: Readonly<Record<string, unknown>>,
  ): boolean {
    return this.runtime?.applyPluginConfig(slotKey, config) ?? false
  }

  /** 就地切换指定插件槽位显隐；运行时未就绪或槽位缺失返回 false。 */
  setSlotVisible(slotKey: string, visible: boolean): boolean {
    return this.runtime?.setSlotVisible(slotKey, visible) ?? false
  }

  /** 仅更新运行态变量值或本地覆盖。 */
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

  /** 每帧推进动画。 */
  update(deltaS: number): void {
    this.runtime?.update(deltaS)
    this.emitScenarioIfChanged()
  }

  dispose(): void {
    this.clear()
    this.modelRoot = null
  }
}
