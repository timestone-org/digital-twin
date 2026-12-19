/**
 * @fileoverview 受控 ESM 特效插件运行时（runtime="esm"）。
 * 通过 Blob URL 动态导入已过服务端安检与客户端哈希核验的 `entry.mjs`，
 * 并以连续帧异常熔断器保护主渲染循环不被单个故障插件拖垮。
 */
import type {
  EffectFrameState,
  EffectPluginContext,
  EffectPluginRuntimeInstance,
} from './pluginTypes'

const MAX_CONSECUTIVE_FRAME_ERRORS = 3

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function validatePluginInstance(
  candidate: unknown,
): EffectPluginRuntimeInstance {
  if (!isObjectRecord(candidate) || typeof candidate.mount !== 'function') {
    throw new Error('ESM 插件工厂必须返回包含 mount(ctx) 方法的对象')
  }
  const mountFn = candidate.mount as (
    ctx: EffectPluginContext,
  ) => void | Promise<void>
  const updateFn =
    typeof candidate.update === 'function'
      ? (candidate.update as (
          ctx: EffectPluginContext,
          frame: EffectFrameState,
        ) => void)
      : undefined
  const applyConfigFn =
    typeof candidate.applyConfig === 'function'
      ? (candidate.applyConfig as (
          ctx: EffectPluginContext,
          nextConfig: Readonly<Record<string, unknown>>,
        ) => void | Promise<void>)
      : undefined
  const disposeFn =
    typeof candidate.dispose === 'function'
      ? (candidate.dispose as (ctx: EffectPluginContext) => void)
      : undefined

  const instance: EffectPluginRuntimeInstance = {
    mount: (ctx) => mountFn.call(candidate, ctx),
  }
  if (updateFn !== undefined) {
    instance.update = (ctx, frame) => updateFn.call(candidate, ctx, frame)
  }
  if (applyConfigFn !== undefined) {
    instance.applyConfig = (ctx, next) =>
      applyConfigFn.call(candidate, ctx, next)
  }
  if (disposeFn !== undefined) {
    instance.dispose = (ctx) => disposeFn.call(candidate, ctx)
  }
  return instance
}

function safeDispose(
  inner: EffectPluginRuntimeInstance,
  ctx: EffectPluginContext,
): void {
  try {
    inner.dispose?.(ctx)
  } catch {
    // 卸载兜底
  }
}

/** 包装插件实例：连续出错超过阈值后自动熔断并触发回调，不崩溃主渲染循环。 */
export function wrapWithCircuitBreaker(
  inner: EffectPluginRuntimeInstance,
  onTrip: (message: string) => void,
): EffectPluginRuntimeInstance {
  let tripped = false
  let consecutiveErrors = 0
  const trip = (ctx: EffectPluginContext, err: unknown): void => {
    tripped = true
    safeDispose(inner, ctx)
    onTrip(err instanceof Error ? err.message : String(err))
  }
  const wrapped: EffectPluginRuntimeInstance = {
    mount: async (ctx) => {
      try {
        await inner.mount(ctx)
      } catch (err) {
        trip(ctx, err)
        throw err
      }
    },
    dispose: (ctx) => {
      tripped = true
      safeDispose(inner, ctx)
    },
  }
  if (inner.applyConfig !== undefined) {
    wrapped.applyConfig = async (ctx, nextConfig) => {
      if (tripped) return
      try {
        await inner.applyConfig?.(ctx, nextConfig)
        consecutiveErrors = 0
      } catch (err) {
        trip(ctx, err)
      }
    }
  }
  if (inner.update !== undefined) {
    wrapped.update = (ctx, frame) => {
      if (tripped) return
      try {
        inner.update?.(ctx, frame)
        consecutiveErrors = 0
      } catch (err) {
        if (++consecutiveErrors >= MAX_CONSECUTIVE_FRAME_ERRORS) trip(ctx, err)
      }
    }
  }
  return wrapped
}

/** 动态导入 ESM 插件源码并返回受熔断器保护的实例。 */
export async function loadEsmPlugin(
  ctx: EffectPluginContext,
  entryFile: string,
  onTrip: (message: string) => void,
): Promise<EffectPluginRuntimeInstance> {
  const source = await ctx.loadAssetText(entryFile)
  const blob = new Blob([source], { type: 'text/javascript' })
  const moduleUrl = URL.createObjectURL(blob)
  try {
    const mod: unknown = await import(/* @vite-ignore */ moduleUrl)
    const defaultExport = isObjectRecord(mod) ? mod.default : undefined
    if (typeof defaultExport !== 'function') {
      throw new Error('ESM 插件缺少 export default 工厂函数')
    }
    const factory = defaultExport as () => unknown
    return wrapWithCircuitBreaker(validatePluginInstance(factory()), onTrip)
  } finally {
    URL.revokeObjectURL(moduleUrl)
  }
}
