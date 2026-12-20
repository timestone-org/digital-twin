/** @fileoverview 任务进行中时的定时轮询控制，空闲或卸载时自动停止且跳过重叠刷新。 */
import { onBeforeUnmount } from 'vue'

/** 定时轮询控制器接口。 */
export interface BusyPolling {
  /** 按最新忙碌状态启动或停止轮询。 */
  sync: (isBusy: boolean) => void
  stop: () => void
  /** 返回宿主是否已卸载。 */
  isDisposed: () => boolean
}

/**
 * 创建绑定组件卸载生命周期的忙碌态定时轮询控制器。
 * @param refresh 单次刷新回调
 * @param intervalMs 轮询间隔毫秒数
 */
export function useBusyPolling(
  refresh: () => Promise<void>,
  intervalMs: number,
): BusyPolling {
  let timer: ReturnType<typeof setInterval> | null = null
  let isRefreshing = false
  let isDisposed = false

  /** 执行单次刷新并跳过重叠调用。 */
  async function tick(): Promise<void> {
    if (isRefreshing) return
    isRefreshing = true
    try {
      await refresh()
    } finally {
      isRefreshing = false
    }
  }

  /** 停止当前定时器。 */
  function stop(): void {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  /**
   * 按忙碌状态启动或停止轮询。
   * @param isBusy 当前是否处于忙碌状态
   */
  function sync(isBusy: boolean): void {
    if (!isBusy) return stop()
    if (isDisposed || timer !== null) return
    timer = setInterval(() => void tick(), intervalMs)
  }

  onBeforeUnmount(() => {
    isDisposed = true
    stop()
  })

  return { sync, stop, isDisposed: () => isDisposed }
}
