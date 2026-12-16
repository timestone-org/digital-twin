/**
 * @fileoverview 孪生编辑器里模型特效模拟验证与运行态诊断的注入通道：连接右栏控件、
 * 3D 编辑视口与配置预览；仅作用于本地预览，不写入大屏配置也不下发设备。
 */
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

const KEY: InjectionKey<TwinEffectSimulationChannel> = Symbol(
  'dt.twin.effectSimulation',
)

/** 在孪生编辑器根部提供模拟验证与运行态诊断通道。 */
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

/** 在检查器或视口中读取模拟验证通道；单独挂载测试时返回 null。 */
export function useTwinEffectSimulation(): TwinEffectSimulationChannel | null {
  return inject(KEY, null)
}
