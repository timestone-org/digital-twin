/** @fileoverview 工作台大屏缩略图加载器，提供按版本复用、并发控制及取消失效能力。 */
import type { InjectionKey } from 'vue'
import { getDashboardThumbnail } from '@/api/dashboardThumbnail'

const MAX_ACTIVE = 2 // 缩略图最大并发加载数
const MAX_CARDS = 60 // 缩略图保留条目上限
/** 缩略图异步加载结果类型。 */
type Result = Promise<string | null>
/** 按大屏标识和版本号加载缩略图的函数类型。 */
type Load = (id: string, version: string) => Result
export const CARD_IMAGE: InjectionKey<Load> = Symbol('card-image') // 卡片缩略图加载器注入键

/** 创建缩略图并发加载调度器。 */
function createQueue() {
  const queue: Array<() => void> = []
  let active = 0
  /** 启动待执行的缩略图加载任务。 */
  function pump() {
    while (active < MAX_ACTIVE && queue.length) queue.shift()?.()
  }
  return (id: string, signal: AbortSignal): Result =>
    new Promise((resolve) => {
      queue.push(() => {
        if (signal.aborted) {
          resolve(null)
          return
        }
        active++
        void getDashboardThumbnail(id, signal)
          .then(
            (image) => resolve(signal.aborted ? null : (image?.data ?? null)),
            () => resolve(null),
          )
          .finally(() => {
            active--
            pump()
          })
      })
      pump()
    })
}

/** 创建工作台缩略图加载与失效控制器。 */
export function createThumbnailCache() {
  const entries = new Map<string, { version: string; result: Result }>()
  const pending = new Map<string, AbortController>()
  const schedule = createQueue()
  /**
   * 使指定大屏的缩略图结果失效并取消未完成的加载。
   * @param id 大屏标识
   */
  function invalidate(id: string) {
    entries.delete(id)
    pending.get(id)?.abort()
    pending.delete(id)
  }
  /**
   * 按大屏标识和版本号加载缩略图，同版本可复用现有结果。
   * @param id 大屏标识
   * @param version 缩略图版本号
   */
  function load(id: string, version: string): Result {
    const old = entries.get(id)
    if (old?.version === version) return old.result
    invalidate(id)
    const controller = new AbortController()
    pending.set(id, controller)
    const result = schedule(id, controller.signal)
    entries.set(id, { version, result })
    if (entries.size > MAX_CARDS) invalidate(entries.keys().next().value ?? '')
    void result.then((data) => {
      if (pending.get(id) !== controller) return
      pending.delete(id)
      if (!data) entries.delete(id)
    })
    return result
  }
  /** 取消全部尚未完成的缩略图加载任务。 */
  function cancelPending() {
    for (const key of pending.keys()) invalidate(key)
  }
  return {
    load,
    invalidate,
    cancelPending,
    clear: () => {
      cancelPending()
      entries.clear()
    },
  }
}
