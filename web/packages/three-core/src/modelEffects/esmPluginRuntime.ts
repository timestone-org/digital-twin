/** @fileoverview 受控 ESM 特效插件运行时，负责加载插件入口并提供运行异常保护。 */
import type {
  EffectFrameState,
  EffectPluginContext,
  EffectPluginRuntimeInstance,
} from './pluginTypes'

const MAX_CONSECUTIVE_FRAME_ERRORS = 3 // 连续帧异常熔断阈值

/**
 * 判断值是否为非空对象记录。
 * @param value 待检测值
 */
function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * 校验并适配插件工厂返回值为标准运行时实例。
 * @param candidate 工厂返回的候选对象
 */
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

/**
 * 安全调用插件卸载方法并忽略其异常。
 * @param inner 内部插件实例
 * @param ctx 插件运行上下文
 */
function safeDispose(
  inner: EffectPluginRuntimeInstance,
  ctx: EffectPluginContext,
): void {
  try {
    inner.dispose?.(ctx)
    // eslint-disable-next-line no-empty
  } catch {}
}

/**
 * 包装插件实例以在连续异常超限时自动停用并触发通知。
 * @param inner 待保护的插件实例
 * @param onTrip 触发保护时的回调
 */
export function wrapWithCircuitBreaker(
  inner: EffectPluginRuntimeInstance,
  onTrip: (message: string) => void,
): EffectPluginRuntimeInstance {
  let tripped = false
  let consecutiveErrors = 0
  /**
   * 停用插件实例、尝试清理并上报错误信息。
   * @param ctx 插件运行上下文
   * @param err 捕获的异常对象
   */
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

/**
 * 加载 ESM 插件入口并返回受异常保护的运行时实例。
 * @param ctx 插件运行上下文
 * @param entryFile 入口文件路径
 * @param onTrip 触发异常保护时的回调
 */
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
