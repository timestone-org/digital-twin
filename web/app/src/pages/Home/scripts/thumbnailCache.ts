/** @fileoverview 单个工作台的缩略图请求合并与排队，按会话和版本失效。 */
import type { InjectionKey } from 'vue'
import { getDashboardThumbnail } from '@/api/dashboardThumbnail'

const MAX_ACTIVE = 2
const MAX_CARDS = 60
type Result = Promise<string | null>
type Load = (id: string, version: string) => Result
export const CARD_IMAGE: InjectionKey<Load> = Symbol('card-image')

function createQueue() {
  const queue: Array<() => void> = []
  let active = 0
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

export function createThumbnailCache() {
  const entries = new Map<string, { version: string; result: Result }>()
  const pending = new Map<string, AbortController>()
  const schedule = createQueue()
  function invalidate(id: string) {
    entries.delete(id)
    pending.get(id)?.abort()
    pending.delete(id)
  }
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
