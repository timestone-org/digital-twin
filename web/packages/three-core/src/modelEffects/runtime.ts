/**
 * @fileoverview 模型特效运行时：按声明式特效包、变量绑定与实时读数平滑驱动全部子图层、
 * 适配世界缩放并在卸载时完整释放 GPU 资源。
 */
import {
  resolveModelEffectScalar,
  type TwinModelEffect,
  type TwinModelEffectValues,
} from '@dt/twin-config'
import * as THREE from 'three'

import { AirflowLayer } from './airflowLayer'
import { HoloFloorLayer } from './holoFloorLayer'
import { MechanicsLayer } from './mechanicsLayer'
import { PluginInstanceRunner, type StageCoordTransform } from './pluginRunner'
import type {
  EffectFrameState,
  EffectPluginDiagnostic,
  EffectPluginInstanceSpec,
} from './pluginTypes'
import type {
  EffectScenarioCondition,
  EffectScenarioSpec,
  ModelEffectPackage,
} from './schema'
import { ModelThemeController } from './themeController'
import { ThermalLayer } from './thermalLayer'

/** 当前变量命中的运行工况。 */
export interface EffectActiveScenario {
  key: string
  label: string
  color: string
  description: string
}

function matchesCondition(
  cond: EffectScenarioCondition,
  readVar: (key: string) => number,
): boolean {
  const val = readVar(cond.var)
  if (cond.op === 'gt') return val > cond.value
  if (cond.op === 'gte') return val >= cond.value
  if (cond.op === 'lt') return val < cond.value
  return val <= cond.value
}

function matchesScenario(
  spec: EffectScenarioSpec,
  readVar: (key: string) => number,
): boolean {
  if (spec.autoMatch === false) return false
  const allOk = spec.all.every((c) => matchesCondition(c, readVar))
  const anyOk =
    spec.any.length === 0 || spec.any.some((c) => matchesCondition(c, readVar))
  return allOk && anyOk
}

function findMatchingScenario(
  scenarios: readonly EffectScenarioSpec[],
  readVar: (key: string) => number,
): EffectScenarioSpec | null {
  for (const spec of scenarios) {
    if (matchesScenario(spec, readVar)) return spec
  }
  return null
}

/** 按声明顺序匹配第一个满足条件的运行工况。 */
export function evaluateEffectScenario(
  scenarios: readonly EffectScenarioSpec[],
  readVar: (key: string) => number,
): EffectActiveScenario | null {
  const hit = findMatchingScenario(scenarios, readVar)
  if (hit === null) return null
  return {
    key: hit.key,
    label: hit.label,
    color: hit.color,
    description: hit.description,
  }
}

type LayerInstance =
  | {
      kind: 'airflow'
      key: string
      defaultEnabled: boolean
      impl: AirflowLayer
    }
  | {
      kind: 'thermal'
      key: string
      defaultEnabled: boolean
      impl: ThermalLayer
    }
  | {
      kind: 'mechanics'
      key: string
      defaultEnabled: boolean
      impl: MechanicsLayer
    }
  | {
      kind: 'holoFloor'
      key: string
      defaultEnabled: boolean
      impl: HoloFloorLayer
    }

function reducedMotionScale(): number {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function')
    return 1
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 0.25
    : 1
}

/** 挂载在单个已加载 GLB 模型上的特效运行时。 */
export class ModelEffectRuntime {
  readonly group = new THREE.Group()
  readonly pkg: ModelEffectPackage
  private readonly themeCtrl: ModelThemeController
  private readonly layers: LayerInstance[] = []
  private readonly pluginRunners: PluginInstanceRunner[] = []
  private readonly smoothed = new Map<string, number>()
  private readonly targets = new Map<string, number>()
  private readonly defaults = new Map<string, number>()
  private readonly slotVisibilityOverrides = new Map<string, boolean>()
  private readonly tmpScale = new THREE.Vector3(1, 1, 1)
  private elapsedS = 0
  private lastConfig: TwinModelEffect | null = null
  private lastOverrides: ModelEffectUserOverrides | undefined = undefined
  private scenarioOverrides: Readonly<Record<string, boolean>> = {}
  private matchedScenario: EffectActiveScenario | null = null
  private appliedTheme: ReturnType<ModelThemeController['applyTheme']> = null
  private hasAppliedState = false

  constructor(
    pkg: ModelEffectPackage,
    modelRoot: THREE.Object3D,
    private readonly onPluginDiagnostic?: (
      diag: EffectPluginDiagnostic,
    ) => void,
  ) {
    this.pkg = pkg
    this.group.name = `model-effect-runtime-${pkg.name}`
    this.applyCoordTransform(pkg.coordTransform)
    for (const v of pkg.variables) {
      this.defaults.set(v.key, v.defaultValue)
      this.targets.set(v.key, v.defaultValue)
      this.smoothed.set(v.key, v.defaultValue)
    }
    this.themeCtrl = new ModelThemeController(modelRoot, pkg.themes, pkg.xray)
    for (const spec of pkg.layers) this.mountLayer(spec, modelRoot)
    for (const pluginSpec of pkg.plugins)
      this.mountPlugin(pluginSpec, modelRoot)
    modelRoot.add(this.group)
  }

  private mountPlugin(
    spec: EffectPluginInstanceSpec,
    modelRoot: THREE.Object3D,
  ): void {
    const runner = new PluginInstanceRunner({
      spec,
      modelRoot,
      readVar: (key) => this.smoothed.get(key) ?? 0,
      getWorldScale: () => this.measureWorldScale(),
      themeCtrl: this.themeCtrl,
      ...(this.onPluginDiagnostic !== undefined
        ? { onStatusChange: this.onPluginDiagnostic }
        : {}),
    })
    this.group.add(runner.group)
    this.pluginRunners.push(runner)
    void runner.mount()
  }

  /** 返回 v2 方案中每个插件实例的运行态诊断信息。 */
  pluginDiagnostics(): readonly EffectPluginDiagnostic[] {
    return this.pluginRunners.map((runner) => runner.diagnostic())
  }

  private applyCoordTransform(ct: StageCoordTransform): void {
    this.group.position.set(ct.position[0], ct.position[1], ct.position[2])
    this.group.rotation.set(
      THREE.MathUtils.degToRad(ct.rotation[0]),
      THREE.MathUtils.degToRad(ct.rotation[1]),
      THREE.MathUtils.degToRad(ct.rotation[2]),
    )
    const scale = Number.isFinite(ct.scale) && ct.scale > 0 ? ct.scale : 1
    this.group.scale.setScalar(scale)
  }

  /** 就地更新整套特效坐标容器的变换，不重建任何图层或插件槽位。 */
  setCoordTransform(ct: StageCoordTransform): void {
    this.applyCoordTransform(ct)
  }

  /** 就地热更新指定插件槽位配置；槽位未挂载时返回 false。 */
  applyPluginConfig(
    slotKey: string,
    config: Readonly<Record<string, unknown>>,
  ): boolean {
    const runner = this.pluginRunners.find((r) => r.spec.key === slotKey)
    if (runner === undefined) return false
    void runner.applyConfig({ ...config })
    return true
  }

  /** 就地切换指定插件槽位显隐状态；槽位未挂载时返回 false。 */
  setSlotVisible(slotKey: string, visible: boolean): boolean {
    const runner = this.pluginRunners.find((r) => r.spec.key === slotKey)
    if (runner === undefined) return false
    this.slotVisibilityOverrides.set(slotKey, visible)
    runner.setVisible(visible)
    return true
  }

  private mountLayer(
    spec: ModelEffectPackage['layers'][number],
    modelRoot: THREE.Object3D,
  ): void {
    const entry = this.createLayer(spec, modelRoot)
    this.group.add(entry.impl.group)
    this.layers.push(entry)
  }

  private createLayer(
    spec: ModelEffectPackage['layers'][number],
    modelRoot: THREE.Object3D,
  ): LayerInstance {
    if (spec.kind === 'airflow') {
      return {
        kind: 'airflow',
        key: spec.key,
        defaultEnabled: spec.defaultEnabled,
        impl: new AirflowLayer(spec),
      }
    }
    if (spec.kind === 'thermal') {
      return {
        kind: 'thermal',
        key: spec.key,
        defaultEnabled: spec.defaultEnabled,
        impl: new ThermalLayer(spec, this.themeCtrl),
      }
    }
    if (spec.kind === 'mechanics') {
      return {
        kind: 'mechanics',
        key: spec.key,
        defaultEnabled: spec.defaultEnabled,
        impl: new MechanicsLayer(
          spec,
          modelRoot,
          this.themeCtrl,
          this.pkg.coordTransform.scale,
        ),
      }
    }
    return {
      kind: 'holoFloor',
      key: spec.key,
      defaultEnabled: spec.defaultEnabled,
      impl: new HoloFloorLayer(spec),
    }
  }

  /** 当前实时变量匹配的自动工况。 */
  activeScenario(): EffectActiveScenario | null {
    return this.matchedScenario
  }

  /** 应用配置项（主题、X-Ray、图层显隐与变量目标值）。 */
  applyState(
    config: TwinModelEffect,
    liveValues: TwinModelEffectValues | undefined,
    overrides?: ModelEffectUserOverrides,
  ): void {
    this.lastConfig = config
    this.lastOverrides = overrides
    this.appliedTheme = this.themeCtrl.applyTheme(
      overrides?.theme ?? config.theme,
    )
    this.themeCtrl.setXray(overrides?.xray ?? config.xray)
    this.applyVariableTargets(config, liveValues, overrides?.varOverrides)
    if (!this.hasAppliedState) {
      this.hasAppliedState = true
      for (const [key, val] of this.targets) this.smoothed.set(key, val)
    }
    this.refreshScenario()
    this.applyLayerVisibility()
  }

  private refreshScenario(): boolean {
    const readTarget = (key: string): number => this.targets.get(key) ?? 0
    const hit = findMatchingScenario(this.pkg.scenarios, readTarget)
    const prevKey = this.matchedScenario?.key ?? ''
    const nextKey = hit?.key ?? ''
    this.scenarioOverrides = hit?.layerOverrides ?? {}
    this.matchedScenario =
      hit === null
        ? null
        : {
            key: hit.key,
            label: hit.label,
            color: hit.color,
            description: hit.description,
          }
    return prevKey !== nextKey
  }

  private isKeyVisible(key: string, defaultEnabled: boolean): boolean {
    const userOv = this.lastOverrides?.layerOverrides?.[key]
    if (userOv !== undefined) return userOv
    const slotOv = this.slotVisibilityOverrides.get(key)
    if (slotOv !== undefined) return slotOv
    const cfgOv = this.lastConfig?.layerOverrides[key]
    if (cfgOv !== undefined) return cfgOv
    return this.scenarioOverrides[key] ?? defaultEnabled
  }

  private applyLayerVisibility(): void {
    for (const layer of this.layers) {
      layer.impl.group.visible = this.isKeyVisible(
        layer.key,
        layer.defaultEnabled,
      )
      if (layer.kind === 'holoFloor') {
        layer.impl.applyPalette(this.appliedTheme?.floorPalette ?? null)
      }
    }
    for (const runner of this.pluginRunners) {
      runner.setVisible(
        this.isKeyVisible(runner.spec.key, runner.spec.defaultEnabled),
      )
    }
  }

  private applyVariableTargets(
    config: TwinModelEffect,
    liveValues: TwinModelEffectValues | undefined,
    varOverrides: Readonly<Record<string, number>> | undefined,
  ): void {
    const ctrlByKey = new Map(config.variables.map((c) => [c.key, c]))
    const keys = new Set<string>([...this.defaults.keys(), ...ctrlByKey.keys()])
    for (const key of keys) {
      const sim = varOverrides?.[key]
      if (sim !== undefined && Number.isFinite(sim)) {
        this.targets.set(key, sim)
        continue
      }
      const def = this.defaults.get(key) ?? 0
      this.targets.set(
        key,
        resolveModelEffectScalar(ctrlByKey.get(key), liveValues?.[key], def),
      )
    }
  }

  private measureWorldScale(): number {
    this.group.getWorldScale(this.tmpScale)
    return Math.max(
      0.01,
      (Math.abs(this.tmpScale.x) +
        Math.abs(this.tmpScale.y) +
        Math.abs(this.tmpScale.z)) /
        3,
    )
  }

  /** 每帧平滑插值变量并驱动全部可见图层与 v2 插件实例。 */
  update(deltaS: number): void {
    if (deltaS <= 0) return
    const dt = Math.min(0.1, deltaS)
    this.elapsedS += dt
    const alpha = 1 - Math.exp(-dt * 8)
    for (const [key, target] of this.targets) {
      const cur = this.smoothed.get(key) ?? target
      this.smoothed.set(key, cur + (target - cur) * alpha)
    }
    if (this.pkg.scenarios.length > 0 && this.refreshScenario()) {
      this.applyLayerVisibility()
    }
    const worldScale = this.measureWorldScale()
    const motion = reducedMotionScale()
    const readVar = (key: string): number => this.smoothed.get(key) ?? 0
    for (const layer of this.layers) {
      if (layer.impl.group.visible) {
        this.stepLayer(layer, dt, readVar, worldScale, motion)
      }
    }
    if (this.pluginRunners.length > 0) {
      const frame: EffectFrameState = {
        dt,
        elapsed: this.elapsedS,
        worldScale,
        motionScale: motion,
        readVar,
      }
      for (const runner of this.pluginRunners) runner.update(frame)
    }
  }

  private stepLayer(
    layer: LayerInstance,
    dt: number,
    readVar: (key: string) => number,
    worldScale: number,
    motion: number,
  ): void {
    if (layer.kind === 'airflow') {
      layer.impl.update(dt, readVar, worldScale, motion)
      return
    }
    if (layer.kind === 'holoFloor') {
      layer.impl.update(this.elapsedS, readVar, motion)
      return
    }
    layer.impl.update(dt, this.elapsedS, readVar, worldScale, motion)
  }

  /** 释放全部 GPU 资源并复原模型材质与节点旋转。 */
  dispose(): void {
    for (const layer of this.layers) layer.impl.dispose()
    this.layers.length = 0
    for (const runner of this.pluginRunners) runner.dispose()
    this.pluginRunners.length = 0
    this.slotVisibilityOverrides.clear()
    this.themeCtrl.dispose()
    this.group.removeFromParent()
  }
}

export interface ModelEffectUserOverrides {
  theme?: string
  xray?: boolean
  layerOverrides?: Readonly<Record<string, boolean>>
  varOverrides?: Readonly<Record<string, number>>
}
