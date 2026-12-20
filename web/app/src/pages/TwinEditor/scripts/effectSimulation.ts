/** @fileoverview 提供模型特效模拟验证与运行态诊断的注入通道，仅供本地预览使用。 */
import type { EffectPluginDiagnostic } from '@dt/three-core'
import type { TwinModelEffectValues } from '@dt/twin-config'
import {
  inject,
  provide,
  ref,
  shallowRef,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from 'vue'

/** 模型特效模拟验证与运行态诊断的注入通道。 */
export interface TwinEffectSimulationChannel {
  overrides: Ref<Record<string, number>>
  liveValues: ComputedRef<TwinModelEffectValues | undefined>
  runtimeError: Ref<string | null>
  runtimeDiagnostics: Ref<readonly EffectPluginDiagnostic[]>
  setVar: (key: string, value: number) => void
  applyPreset: (values: Readonly<Record<string, number>>) => void
  clear: () => void
  setRuntimeError: (message: string | null) => void
  setRuntimeDiagnostics: (
    diagnostics: readonly EffectPluginDiagnostic[],
  ) => void
  registerRetry: (handler: (() => void) | null) => void
  retryRuntime: () => void
}

// 模拟验证通道注入键
const KEY: InjectionKey<TwinEffectSimulationChannel> = Symbol(
  'dt.twin.effectSimulation',
)

/**
 * 创建并提供模型特效模拟验证与运行态诊断通道。
 * @param liveValues 当前实时特效变量值引用
 */
export function provideTwinEffectSimulation(
  liveValues: ComputedRef<TwinModelEffectValues | undefined>,
): TwinEffectSimulationChannel {
  const overrides = ref<Record<string, number>>({})
  const runtimeError = ref<string | null>(null)
  const runtimeDiagnostics = shallowRef<readonly EffectPluginDiagnostic[]>([])
  let retryHandler: (() => void) | null = null
  const channel: TwinEffectSimulationChannel = {
    overrides,
    liveValues,
    runtimeError,
    runtimeDiagnostics,
    setVar: (key, value) => {
      if (!Number.isFinite(value)) return
      overrides.value = { ...overrides.value, [key]: value }
    },
    applyPreset: (values) => {
      overrides.value = { ...values }
    },
    clear: () => {
      overrides.value = {}
    },
    setRuntimeError: (message) => {
      runtimeError.value = message
    },
    setRuntimeDiagnostics: (diagnostics) => {
      runtimeDiagnostics.value = diagnostics
    },
    registerRetry: (handler) => {
      retryHandler = handler
    },
    retryRuntime: () => {
      retryHandler?.()
    },
  }
  provide(KEY, channel)
  return channel
}

/** 读取当前上下文中的模型特效模拟验证通道，未提供时返回 null。 */
export function useTwinEffectSimulation(): TwinEffectSimulationChannel | null {
  return inject(KEY, null)
}
