/** @fileoverview 依据接收时间跟踪点位样本的新鲜度与超时集合。 */
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'

export const STREAM_TIMEOUT_MS = 180_000 // 点位数据超时判定毫秒数

/**
 * 跟踪各点位样本是否超时。
 * @param isConnected 实时通道连接状态引用
 */
export function useSampleFreshness(isConnected: Ref<boolean>) {
  const received = ref(new Map<string, number>())
  const now = ref(Date.now())
  const timer = setInterval(() => {
    now.value = Date.now()
  }, 1000)
  let last = new Set<string>()
  const staleKeys = computed(() => {
    const next = new Set(
      [...received.value]
        .filter(([, at]) => now.value - at >= STREAM_TIMEOUT_MS)
        .map(([key]) => key),
    )
    if (next.size === last.size && [...next].every((key) => last.has(key)))
      return last
    last = next
    return next
  })
  watch(isConnected, (connected) => {
    if (!connected)
      received.value = new Map(
        [...received.value.keys()].map((key) => [key, -Infinity]),
      )
  })
  onBeforeUnmount(() => clearInterval(timer))
  return {
    staleKeys,
    reset: () => {
      received.value = new Map()
    },
    mark: (keys: readonly string[]) => {
      now.value = Date.now()
      const next = new Map(received.value)
      for (const key of keys) next.set(key, now.value)
      received.value = next
    },
  }
}
