/**
 * @fileoverview 孪生编辑器里模型特效模拟验证的注入通道：连接右栏模拟控件与 3D 编辑视口，
 * 仅作用于本地预览，不写入大屏配置也不下发设备。
 */
import type { TwinModelEffectValues } from '@dt/twin-config'
import {
  inject,
  provide,
  ref,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from 'vue'

export interface TwinEffectSimulationChannel {
  overrides: Ref<Record<string, number>>
  liveValues: ComputedRef<TwinModelEffectValues | undefined>
  setVar: (key: string, value: number) => void
  applyPreset: (values: Readonly<Record<string, number>>) => void
  clear: () => void
}

const KEY: InjectionKey<TwinEffectSimulationChannel> = Symbol(
  'dt.twin.effectSimulation',
)

/** 在孪生编辑器根部提供模拟验证通道。 */
export function provideTwinEffectSimulation(
  liveValues: ComputedRef<TwinModelEffectValues | undefined>,
): TwinEffectSimulationChannel {
  const overrides = ref<Record<string, number>>({})
  const channel: TwinEffectSimulationChannel = {
    overrides,
    liveValues,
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
  }
  provide(KEY, channel)
  return channel
}

/** 在检查器或视口中读取模拟验证通道；单独挂载测试时返回 null。 */
export function useTwinEffectSimulation(): TwinEffectSimulationChannel | null {
  return inject(KEY, null)
}
