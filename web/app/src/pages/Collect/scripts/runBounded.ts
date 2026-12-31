/** @fileoverview 按并发上限执行异步任务，并按输入顺序返回各项结算结果。 */

export const BATCH_CONCURRENCY = 4 // 默认并发执行上限

/**
 * 限并发执行全部异步任务，单项失败不影响其余任务。
 * @param items 输入项列表
 * @param task 单项异步处理函数
 * @param limit 同时执行的最大任务数
 */
export async function runBounded<T, R>(
  items: readonly T[],
  task: (item: T) => Promise<R>,
  limit: number = BATCH_CONCURRENCY,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length)
  const queue = items.entries()
  /** 持续领取并执行尚未处理的待办任务。 */
  async function worker(): Promise<void> {
    for (const [index, item] of queue) {
      try {
        results[index] = { status: 'fulfilled', value: await task(item) }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    worker(),
  )
  await Promise.all(workers)
  return results
}
