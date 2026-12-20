/** @fileoverview 每个 AppShell 单独持有顶栏右上角 AI 助手入口的挂载宿主。 */
import { inject, provide, shallowRef } from 'vue'
import type { InjectionKey, ShallowRef } from 'vue'

/** 顶栏 AI 助手入口的挂载宿主与紧凑模式状态。 */
export interface TopbarAssistantSlot {
  host: ShallowRef<HTMLElement | null>
  compact: ShallowRef<boolean>
}

// 顶栏助手插槽注入键
const TOPBAR_ASSISTANT: InjectionKey<TopbarAssistantSlot> =
  Symbol('topbar-assistant')

/** 在当前外壳作用域创建顶栏助手插槽。 */
export function provideTopbarAssistant(): TopbarAssistantSlot {
  const slot: TopbarAssistantSlot = {
    host: shallowRef<HTMLElement | null>(null),
    compact: shallowRef(false),
  }
  provide(TOPBAR_ASSISTANT, slot)
  return slot
}

/** 读取当前外壳的顶栏助手插槽；脱离外壳时返回 null。 */
export function useTopbarAssistant(): TopbarAssistantSlot | null {
  return inject(TOPBAR_ASSISTANT, null)
}
