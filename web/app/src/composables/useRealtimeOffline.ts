/** @fileoverview 判定实时通道是否持续断开并达到离线告警阈值。 */
import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

import { useRealtimeChannel } from '@/composables/useRealtimeChannel'

export const OFFLINE_GRACE_MS = 3_000 // 判定离线前的宽限毫秒数

/**
 * 监听实时连接并输出持续离线状态。
 * @param graceMs 触发离线的断开持续毫秒数
 */
export function useRealtimeOffline(graceMs = OFFLINE_GRACE_MS): Ref<boolean> {
  const channel = useRealtimeChannel()
  const isOffline = ref(false)
  let timer: ReturnType<typeof setTimeout> | null = null

  /** 清除当前待触发的离线判定定时器。 */
  function clear(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  watch(
    channel.isConnected,
    (isUp) => {
      clear()
      if (isUp) {
        isOffline.value = false
        return
      }
      timer = setTimeout(() => {
        isOffline.value = true
      }, graceMs)
    },
    { immediate: true },
  )

  onBeforeUnmount(clear)

  return isOffline
}
