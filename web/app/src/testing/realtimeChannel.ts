/** @fileoverview 用于测试场景的离线假实时通道替身。 */
import type { ModuleConnectionState } from '@dt/contracts'
import { computed, ref, type ComputedRef, type Ref } from 'vue'

/** 离线假实时通道对外暴露的契约接口。 */
export interface FakeChannel {
  isConnected: ComputedRef<boolean>
  /** 当前连接状态。 */
  connectionState: Ref<ModuleConnectionState>
  /** 服务端是否拒绝了连接。 */
  isRejected: Ref<boolean>
  /** 按调用顺序记录的已订阅主题列表。 */
  topics: string[]
  subscribe: (topic: string, handler: (payload: object) => void) => () => void
  /** 向最后一个订阅者手工推送一帧消息。 */
  push: (payload: object) => void
}

/**
 * 创建一条不发起真实连接的假实时通道。
 * @param isConnected 初始是否处于已连接状态
 */
export function fakeRealtimeChannel(isConnected = true): FakeChannel {
  const state = ref<ModuleConnectionState>(isConnected ? 'open' : 'closed')
  const topics: string[] = []
  let last: ((payload: object) => void) | null = null

  return {
    connectionState: state,
    isConnected: computed(() => state.value === 'open'),
    isRejected: ref(false),
    topics,
    subscribe: (topic, handler) => {
      topics.push(topic)
      last = handler
      return () => {
        last = null
      }
    },
    push: (payload) => last?.(payload),
  }
}
