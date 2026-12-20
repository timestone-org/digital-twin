/** @fileoverview 内置标准特效插件与声明式模板插件的统一运行时适配器。 */
import * as THREE from 'three'

import { AirflowLayer } from './airflowLayer'
import { HoloFloorLayer } from './holoFloorLayer'
import { MechanicsLayer } from './mechanicsLayer'
import type {
  EffectFrameState,
  EffectPluginContext,
  EffectPluginRuntimeInstance,
} from './pluginTypes'
import {
  parseBuiltinLayerSpec,
  parseEffectXraySpec,
  type EffectLayerSpec,
} from './schema'
import { ModelThemeController } from './themeController'
import { ThermalLayer } from './thermalLayer'

/** 内置特效插件支持的目标类型。 */
export type BuiltinTargetKind =
  'airflow' | 'thermal' | 'mechanics' | 'holoFloor' | 'xray'

// 插件标识到内置目标类型的映射表
const ENTRY_TARGET_MAP: Readonly<Record<string, BuiltinTargetKind>> = {
  'builtin:airflow': 'airflow',
  'builtin.airflow': 'airflow',
  airflow: 'airflow',
  'builtin:thermal': 'thermal',
  'builtin.thermal': 'thermal',
  thermal: 'thermal',
  'builtin:mechanics': 'mechanics',
  'builtin.mechanics': 'mechanics',
  mechanics: 'mechanics',
  'builtin:holoFloor': 'holoFloor',
  'builtin.holo-floor': 'holoFloor',
  holoFloor: 'holoFloor',
  'builtin:xray': 'xray',
  'builtin.material-theme-xray': 'xray',
  xray: 'xray',
  materialThemeXray: 'xray',
}

/**
 * 根据插件标识或入口名称解析对应的内置目标类型。
 * @param slug 插件标识
 * @param entry 插件入口名称
 */
export function resolveBuiltinTargetKind(
  slug: string,
  entry: string,
): BuiltinTargetKind | null {
  return ENTRY_TARGET_MAP[entry] ?? ENTRY_TARGET_MAP[slug] ?? null
}

/**
 * 判断值是否为合法的三维数值元组。
 * @param val 待校验值
 */
function isVec3Tuple(val: unknown): val is [number, number, number] {
  return (
    Array.isArray(val) &&
    val.length === 3 &&
    val.every((n) => typeof n === 'number' && Number.isFinite(n))
  )
}

/**
 * 规整机械动画插件配置中的简写字段。
 * @param raw 原始配置对象
 */
function normalizeMechanicsConfig(
  raw: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw }
  if (isVec3Tuple(raw.beaconTower)) {
    out.beaconTower = {
      position: raw.beaconTower,
      height: 0.65,
      radius: 0.11,
      speedVar: 'fanFrequency',
      faultVar: 'faultState',
    }
  }
  return out
}

/**
 * 判断节点是否为特效覆盖层节点。
 * @param obj 待检测对象节点
 */
function isEffectOverlayNode(obj: THREE.Object3D): boolean {
  return (
    obj.name.startsWith('model-effect-runtime-') ||
    obj.name.startsWith('effect-plugin-') ||
    obj.name.startsWith('effect-xray-wireframe-')
  )
}

/**
 * 规整透视插件配置，缺失外壳节点名时自动从模型中提取候选。
 * @param raw 原始配置对象
 * @param modelRoot 模型根节点
 */
function normalizeXrayConfig(
  raw: Readonly<Record<string, unknown>>,
  modelRoot: THREE.Object3D,
): Record<string, unknown> {
  const names = Array.isArray(raw.shellNodeNames)
    ? raw.shellNodeNames.filter((x): x is string => typeof x === 'string')
    : []
  if (names.length > 0) return { ...raw, shellNodeNames: names }
  const fallback: string[] = []
  const stack: THREE.Object3D[] = [modelRoot]
  while (stack.length > 0) {
    const obj = stack.pop()
    if (obj === undefined) continue
    if (obj !== modelRoot && isEffectOverlayNode(obj)) continue
    if (obj instanceof THREE.Mesh && obj.name.trim() !== '') {
      fallback.push(obj.name.trim())
    }
    for (let i = obj.children.length - 1; i >= 0; i -= 1) {
      const child = obj.children[i]
      if (child !== undefined) stack.push(child)
    }
  }
  return {
    ...raw,
    shellNodeNames:
      fallback.length > 0 ? fallback.slice(0, 6) : ['PreviewStageShell'],
  }
}

/** 已挂载的内置特效句柄。 */
interface MountedHandle {
  /**
   * 推进特效帧更新。
   * @param frame 帧状态快照
   */
  update(frame: EffectFrameState): void
  /**
   * 切换特效显隐状态。
   * @param visible 是否可见
   */
  setVisible?(visible: boolean): void
  /** 释放已挂载的特效资源。 */
  dispose(): void
}

/**
 * 根据图层配置创建并挂载对应的内置特效句柄。
 * @param spec 特效图层配置
 * @param ctx 插件运行上下文
 * @param sharedThemeCtrl 共享主题控制器
 */
function bindLayerHandle(
  spec: EffectLayerSpec,
  ctx: EffectPluginContext,
  sharedThemeCtrl?: ModelThemeController,
): MountedHandle {
  if (spec.kind === 'airflow') {
    const layer = new AirflowLayer(spec)
    ctx.root.add(layer.group)
    return {
      update: (f) => layer.update(f.dt, f.readVar, f.worldScale, f.motionScale),
      dispose: () => layer.dispose(),
    }
  }
  if (spec.kind === 'holoFloor') {
    const layer = new HoloFloorLayer(spec)
    ctx.root.add(layer.group)
    return {
      update: (f) => layer.update(f.elapsed, f.readVar, f.motionScale),
      dispose: () => layer.dispose(),
    }
  }
  const ownedThemeCtrl =
    sharedThemeCtrl === undefined
      ? new ModelThemeController(ctx.modelRoot, [], null)
      : null
  const themeCtrl = ownedThemeCtrl ?? sharedThemeCtrl
  if (themeCtrl === undefined) {
    throw new Error('缺少可用主题控制器')
  }
  /**
   * 包装图层销毁操作并同步清理或恢复主题控制器。
   * @param layerDispose 图层销毁函数
   */
  const cleanup =
    (layerDispose: () => void): (() => void) =>
    () => {
      layerDispose()
      if (ownedThemeCtrl !== null) ownedThemeCtrl.dispose()
      else sharedThemeCtrl?.reapplyCurrentState()
    }
  if (spec.kind === 'thermal') {
    const layer = new ThermalLayer(spec, themeCtrl)
    ctx.root.add(layer.group)
    return {
      update: (f) =>
        layer.update(f.dt, f.elapsed, f.readVar, f.worldScale, f.motionScale),
      dispose: cleanup(() => layer.dispose()),
    }
  }
  const layer = new MechanicsLayer(
    spec,
    ctx.modelRoot,
    themeCtrl,
    ctx.worldScale,
  )
  ctx.root.add(layer.group)
  return {
    update: (f) =>
      layer.update(f.dt, f.elapsed, f.readVar, f.worldScale, f.motionScale),
    dispose: cleanup(() => layer.dispose()),
  }
}

/**
 * 解析配置并挂载非透视类内置图层目标。
 * @param target 内置目标类型
 * @param ctx 插件运行上下文
 * @param config 插件配置对象
 * @param sharedThemeCtrl 共享主题控制器
 */
function mountLayerTarget(
  target: Exclude<BuiltinTargetKind, 'xray'>,
  ctx: EffectPluginContext,
  config: Readonly<Record<string, unknown>>,
  sharedThemeCtrl?: ModelThemeController,
): MountedHandle {
  const raw =
    target === 'mechanics' ? normalizeMechanicsConfig(config) : { ...config }
  const spec = parseBuiltinLayerSpec(target, `plugin-${target}`, raw)
  return bindLayerHandle(spec, ctx, sharedThemeCtrl)
}

/**
 * 解析配置并挂载透视类内置目标。
 * @param ctx 插件运行上下文
 * @param config 插件配置对象
 * @param visible 初始可见性
 * @param sharedThemeCtrl 共享主题控制器
 */
function mountXrayTarget(
  ctx: EffectPluginContext,
  config: Readonly<Record<string, unknown>>,
  visible: boolean,
  sharedThemeCtrl?: ModelThemeController,
): MountedHandle {
  const spec = parseEffectXraySpec(normalizeXrayConfig(config, ctx.modelRoot))
  if (sharedThemeCtrl !== undefined) {
    sharedThemeCtrl.setXraySpec(spec)
    sharedThemeCtrl.setXray(visible)
    return {
      update: () => undefined,
      setVisible: (nextVisible: boolean) =>
        sharedThemeCtrl.setXray(nextVisible),
      dispose: () => {
        sharedThemeCtrl.setXray(false)
        sharedThemeCtrl.setXraySpec(null)
      },
    }
  }
  const ctrl = new ModelThemeController(ctx.modelRoot, [], spec)
  ctrl.setXray(visible)
  return {
    update: () => undefined,
    setVisible: (nextVisible: boolean) => ctrl.setXray(nextVisible),
    dispose: () => ctrl.dispose(),
  }
}

/**
 * 解析声明式模板中的配置占位符引用。
 * @param expr 待解析表达式
 * @param config 当前配置对象
 */
function resolveBindingValue(
  expr: unknown,
  config: Readonly<Record<string, unknown>>,
): unknown {
  if (typeof expr === 'string' && expr.startsWith('$config.')) {
    return config[expr.slice('$config.'.length)]
  }
  if (Array.isArray(expr)) {
    return expr.map((item) => resolveBindingValue(item, config))
  }
  if (typeof expr === 'object' && expr !== null) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(expr)) {
      const resolved = resolveBindingValue(v, config)
      if (resolved !== undefined) out[k] = resolved
    }
    return out
  }
  return expr
}

/**
 * 合并默认配置、用户配置与模板绑定表达式。
 * @param baseDefaults 基础默认配置
 * @param nextConfig 用户传入配置
 * @param bindings 字段绑定映射
 */
function applyTemplateBindings(
  baseDefaults: Readonly<Record<string, unknown>>,
  nextConfig: Readonly<Record<string, unknown>>,
  bindings: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...baseDefaults, ...nextConfig }
  for (const [targetKey, expr] of Object.entries(bindings)) {
    const resolved = resolveBindingValue(expr, nextConfig)
    if (resolved !== undefined) merged[targetKey] = resolved
  }
  return merged
}

/**
 * 构造支持热更新配置的内置或声明式插件运行时实例。
 * @param target 内置目标类型
 * @param baseDefaults 基础默认配置
 * @param sharedThemeCtrl 共享主题控制器
 * @param bindings 字段绑定映射
 */
export function createBuiltinPluginInstance(
  target: BuiltinTargetKind,
  baseDefaults: Readonly<Record<string, unknown>> = {},
  sharedThemeCtrl?: ModelThemeController,
  bindings: Readonly<Record<string, unknown>> = {},
): EffectPluginRuntimeInstance {
  let handle: MountedHandle | null = null
  let visible = true

  /**
   * 释放当前句柄并按新配置重新挂载目标特效。
   * @param ctx 插件运行上下文
   * @param nextConfig 最新配置对象
   */
  const rebuild = (
    ctx: EffectPluginContext,
    nextConfig: Readonly<Record<string, unknown>>,
  ): void => {
    handle?.dispose()
    handle = null
    const merged = applyTemplateBindings(baseDefaults, nextConfig, bindings)
    handle =
      target === 'xray'
        ? mountXrayTarget(ctx, merged, visible, sharedThemeCtrl)
        : mountLayerTarget(target, ctx, merged, sharedThemeCtrl)
  }

  return {
    mount: (ctx) => rebuild(ctx, ctx.config),
    applyConfig: (ctx, nextConfig) => rebuild(ctx, nextConfig),
    setVisible: (nextVisible) => {
      visible = nextVisible
      handle?.setVisible?.(nextVisible)
    },
    update: (_ctx, frame) => handle?.update(frame),
    dispose: () => {
      handle?.dispose()
      handle = null
    },
  }
}

/**
 * 加载声明式模板定义并构造对应的内置插件实例。
 * @param ctx 插件运行上下文
 * @param entryFile 模板入口文件路径
 * @param sharedThemeCtrl 共享主题控制器
 */
export async function loadDeclarativeTemplatePlugin(
  ctx: EffectPluginContext,
  entryFile: string,
  sharedThemeCtrl?: ModelThemeController,
): Promise<EffectPluginRuntimeInstance> {
  const text = await ctx.loadAssetText(entryFile)
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('declarative 模板必须是 JSON 对象')
  }
  const rec = parsed as Record<string, unknown>
  const targetKind = typeof rec.targetKind === 'string' ? rec.targetKind : ''
  const target = resolveBuiltinTargetKind('', targetKind)
  if (target === null) {
    throw new Error(`不受支持的声明式模板目标：${targetKind}`)
  }
  const defaults =
    typeof rec.defaults === 'object' &&
    rec.defaults !== null &&
    !Array.isArray(rec.defaults)
      ? (rec.defaults as Record<string, unknown>)
      : {}
  const bindings =
    typeof rec.bindings === 'object' &&
    rec.bindings !== null &&
    !Array.isArray(rec.bindings)
      ? (rec.bindings as Record<string, unknown>)
      : {}
  return createBuiltinPluginInstance(
    target,
    defaults,
    sharedThemeCtrl,
    bindings,
  )
}
