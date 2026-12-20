/**
 * @fileoverview 跨标签页会话刷新互斥锁，用于串行化令牌轮换任务；无法获取锁时仍直接执行任务。
 */

const LOCK_NAME = 'dt.auth.refresh' // 会话刷新锁名

const LOCK_WAIT_MS = 5_000 // 等锁超时毫秒数

/** 跨标签页互斥锁请求接口。 */
interface LockRequester {
  /**
   * 申请指定名称的互斥锁并在持有期间执行异步回调。
   * @param name 锁名称
   * @param options 申请锁的控制选项
   * @param callback 获锁后执行的异步任务
   */
  request(
    name: string,
    options: { signal: AbortSignal },
    callback: () => Promise<unknown>,
  ): Promise<unknown>
}

/**
 * 判断给定值是否符合互斥锁请求接口契约。
 * @param value 待校验的值
 */
function isLockRequester(value: unknown): value is LockRequester {
  if (typeof value !== 'object' || value === null) return false
  return 'request' in value && typeof value.request === 'function'
}

/**
 * 在跨标签页互斥锁内执行异步任务；无法获取锁时直接执行任务。
 * @param task 需要串行执行的异步任务
 */
export async function withSessionLock<T>(task: () => Promise<T>): Promise<T> {
  const locks: unknown = navigator.locks
  if (!isLockRequester(locks)) return await task()
  const slot: { running: Promise<T> | null } = { running: null }
  try {
    await locks.request(
      LOCK_NAME,
      { signal: AbortSignal.timeout(LOCK_WAIT_MS) },
      () => {
        slot.running = task()
        return slot.running
      },
    )
  } catch {
    if (slot.running === null) return await task()
  }
  return slot.running === null ? await task() : await slot.running
}
