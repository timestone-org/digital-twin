/** @fileoverview 依据接收时间跟踪点位样本的新鲜度与超时集合。 */
import {
  computed,
  onBeforeUnmount,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue'

export const STREAM_TIMEOUT_MS = 180_000 // 点位数据超时判定毫秒数

/**
 * 判断两个字符串集合成员是否完全一致。
 * @param left 左侧集合
 * @param right 右侧集合
 */
function sameSet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left.size !== right.size) return false
  for (const key of left) {
    if (!right.has(key)) return false
  }
  return true
}

/**
 * 跟踪各点位样本是否超时。
 * @param isConnected 实时通道连接状态引用
 */
export function useSampleFreshness(isConnected: Ref<boolean>): {
  staleKeys: ComputedRef<Set<string>>
  reset: () => void
  mark: (keys: readonly string[]) => void
} {
  const received = new Map<string, number>()
  const stale = shallowRef(new Set<string>())
  const staleKeys = computed(() => stale.value)

  /**
   * 按指定时间戳重算超时点位集合，仅在成员变化时替换引用。
   * @param now 当前毫秒时间戳
   */
  function refresh(now: number): void {
    let next: Set<string> | null = null
    for (const [key, at] of received) {
      if (now - at >= STREAM_TIMEOUT_MS) {
        next ??= new Set<string>()
        next.add(key)
      }
    }
    if (next === null) {
      if (stale.value.size > 0) stale.value = new Set()
      return
    }
    if (!sameSet(next, stale.value)) stale.value = next
  }

  const timer = setInterval(() => {
    if (received.size > 0) refresh(Date.now())
  }, 1000)

  watch(isConnected, (connected) => {
    if (connected || received.size === 0) return
    for (const key of received.keys()) received.set(key, -Infinity)
    const next = new Set(received.keys())
    if (!sameSet(next, stale.value)) stale.value = next
  })

  onBeforeUnmount(() => clearInterval(timer))

  return {
    staleKeys,
    reset: () => {
      received.clear()
      if (stale.value.size > 0) stale.value = new Set()
    },
    mark: (keys: readonly string[]) => {
      const now = Date.now()
      let hasRecovered = false
      for (const key of keys) {
        received.set(key, now)
        if (stale.value.has(key)) hasRecovered = true
      }
      if (hasRecovered) refresh(now)
    },
  }
}
