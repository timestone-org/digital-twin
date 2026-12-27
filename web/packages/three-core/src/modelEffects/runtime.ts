/** @fileoverview 模型特效运行时，根据特效包、变量绑定与实时数值驱动各图层与插件实例。 */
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

/**
 * 判断当前变量值是否满足单条工况条件。
 * @param cond 工况判断条件
 * @param readVar 变量读取函数
 */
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

/**
 * 判断当前变量值集合是否匹配指定运行工况。
 * @param spec 工况规范
 * @param readVar 变量读取函数
 */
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

/**
 * 按声明顺序查找首个满足条件的运行工况。
 * @param scenarios 工况列表
 * @param readVar 变量读取函数
 */
function findMatchingScenario(
  scenarios: readonly EffectScenarioSpec[],
  readVar: (key: string) => number,
): EffectScenarioSpec | null {
  for (const spec of scenarios) {
    if (matchesScenario(spec, readVar)) return spec
  }
  return null
}

/**
 * 评估并返回首个满足当前变量值的运行工况摘要。
 * @param scenarios 工况列表
 * @param readVar 变量读取函数
 */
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

/** 特效图层运行时实例联合类型。 */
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
  private motionScale = 1
  private motionQuery: MediaQueryList | null = null
  /** 响应系统减少动态偏好变更并同步动效速率系数。 */
  private readonly onMotionChange = (): void => {
    this.motionScale = this.motionQuery?.matches ? 0.25 : 1
  }

  /**
   * 根据特效包在目标模型上初始化主题控制器、图层与插件实例。
   * @param pkg 特效包定义
   * @param modelRoot 模型根节点
   * @param onPluginDiagnostic 插件诊断状态回调
   */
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
    if (pkg.scenarios.length > 0) {
      this.refreshScenario()
      this.applyLayerVisibility()
    }
    this.bindMotionPreference()
    modelRoot.add(this.group)
  }

  /** 绑定系统减少动态偏好监听并缓存初始动效速率系数。 */
  private bindMotionPreference(): void {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    )
      return
    this.motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    this.motionScale = this.motionQuery.matches ? 0.25 : 1
    this.motionQuery.addEventListener?.('change', this.onMotionChange)
  }

  /**
   * 创建并启动单个插件实例运行器。
   * @param spec 插件实例规范
   * @param modelRoot 模型根节点
   */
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

  /** 获取当前方案中各插件实例的诊断快照。 */
  pluginDiagnostics(): readonly EffectPluginDiagnostic[] {
    return this.pluginRunners.map((runner) => runner.diagnostic())
  }

  /**
   * 将局部坐标变换参数应用到特效根容器。
   * @param ct 坐标变换参数
   */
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

  /**
   * 原地更新整套特效容器的局部坐标变换。
   * @param ct 坐标变换参数
   */
  setCoordTransform(ct: StageCoordTransform): void {
    this.applyCoordTransform(ct)
  }

  /**
   * 热更新指定插件槽位的配置。
   * @param slotKey 插件槽位键名
   * @param config 最新配置对象
   */
  applyPluginConfig(
    slotKey: string,
    config: Readonly<Record<string, unknown>>,
  ): boolean {
    const runner = this.pluginRunners.find((r) => r.spec.key === slotKey)
    if (runner === undefined) return false
    void runner.applyConfig({ ...config })
    return true
  }

  /**
   * 切换指定插件槽位的可见状态。
   * @param slotKey 插件槽位键名
   * @param visible 是否可见
   */
  setSlotVisible(slotKey: string, visible: boolean): boolean {
    const runner = this.pluginRunners.find((r) => r.spec.key === slotKey)
    if (runner === undefined) return false
    this.slotVisibilityOverrides.set(slotKey, visible)
    runner.setVisible(visible)
    return true
  }

  /**
   * 创建并挂载单个内置特效图层。
   * @param spec 图层规范
   * @param modelRoot 模型根节点
   */
  private mountLayer(
    spec: ModelEffectPackage['layers'][number],
    modelRoot: THREE.Object3D,
  ): void {
    const entry = this.createLayer(spec, modelRoot)
    this.group.add(entry.impl.group)
    this.layers.push(entry)
  }

  /**
   * 根据图层类型创建对应的运行时图层实例。
   * @param spec 图层规范
   * @param modelRoot 模型根节点
   */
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

  /**
   * 应用主题、透视开关、图层显隐与运行变量目标值。
   * @param config 模型特效配置
   * @param liveValues 实时变量键值表
   * @param overrides 用户覆盖项
   */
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

  /** 重新匹配当前自动工况并返回是否发生切换。 */
  private refreshScenario(): boolean {
    /**
     * 读取指定变量当前的目标值。
     * @param key 变量键名
     */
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

  /**
   * 按覆盖优先级解析指定图层或槽位的可见性。
   * @param key 图层或槽位键名
   * @param defaultEnabled 默认显隐值
   */
  private isKeyVisible(key: string, defaultEnabled: boolean): boolean {
    const userOv = this.lastOverrides?.layerOverrides?.[key]
    if (userOv !== undefined) return userOv
    const slotOv = this.slotVisibilityOverrides.get(key)
    if (slotOv !== undefined) return slotOv
    const cfgOv = this.lastConfig?.layerOverrides[key]
    if (cfgOv !== undefined) return cfgOv
    return this.scenarioOverrides[key] ?? defaultEnabled
  }

  /** 同步全部图层与插件槽位的可见状态及底座主题色板。 */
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

  /**
   * 解析配置绑定、实时值与覆盖值并更新变量目标表。
   * @param config 模型特效配置
   * @param liveValues 实时变量键值表
   * @param varOverrides 手动变量覆盖值表
   */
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

  /** 测量特效根容器在世界空间中的平均缩放系数。 */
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

  /**
   * 平滑插值运行变量并推进所有可见图层与插件实例更新。
   * @param deltaS 帧间隔秒数
   */
  update(deltaS: number): void {
    if (deltaS <= 0) return
    const dt = Math.min(0.1, deltaS)
    this.elapsedS += dt
    const alpha = 1 - Math.exp(-dt * 8)
    for (const [key, target] of this.targets) {
      const cur = this.smoothed.get(key) ?? target
      this.smoothed.set(key, cur + (target - cur) * alpha)
    }
    const worldScale = this.measureWorldScale()
    const motion = this.motionScale
    /**
     * 读取指定变量当前平滑后的数值。
     * @param key 变量键名
     */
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

  /**
   * 推进单个内置图层的帧更新。
   * @param layer 图层运行时实例
   * @param dt 限幅后的帧间隔秒数
   * @param readVar 变量读取函数
   * @param worldScale 世界缩放系数
   * @param motion 动效速率系数
   */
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

  /** 释放全部图层、插件与主题资源并解除节点挂载。 */
  dispose(): void {
    this.motionQuery?.removeEventListener?.('change', this.onMotionChange)
    this.motionQuery = null
    for (const layer of this.layers) layer.impl.dispose()
    this.layers.length = 0
    for (const runner of this.pluginRunners) runner.dispose()
    this.pluginRunners.length = 0
    this.slotVisibilityOverrides.clear()
    this.themeCtrl.dispose()
    this.group.removeFromParent()
  }
}

/** 用户对模型特效的临时交互覆盖项。 */
export interface ModelEffectUserOverrides {
  theme?: string
  xray?: boolean
  layerOverrides?: Readonly<Record<string, boolean>>
  varOverrides?: Readonly<Record<string, number>>
}
