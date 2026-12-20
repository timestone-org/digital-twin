/** @fileoverview 验证异步请求竞态防护对成功回调、过期结果丢弃、取消及信号中止的行为。 */
import { describe, expect, it, vi } from 'vitest'

import { useRacedFetch, type RacedHandlers } from '@/composables/useRacedFetch'

/** 字符串延迟 Promise 的兑现回调类型。 */
type Resolve = (value: string) => void

/** 创建可外部手动兑现的字符串延迟 Promise 控制器。 */
function deferred(): { promise: Promise<string>; resolve: Resolve } {
  /** 兑现当前延迟 Promise。 */
  let resolve: Resolve = () => {}
  const promise = new Promise<string>((done) => (resolve = done))
  return { promise, resolve }
}

/** 创建用于观测竞态防护回调调用的模拟回调集合。 */
function handlers() {
  return {
    ok: vi.fn<RacedHandlers<string>['ok']>(),
    fail: vi.fn<RacedHandlers<string>['fail']>(),
    settled: vi.fn<RacedHandlers<string>['settled']>(),
  }
}

/** 异步竞态防护行为测试。 */
describe('useRacedFetch', () => {
  /** 验证最新请求成功时触发成功回调与结束回调。 */
  it('把结果交给成功回调', async () => {
    const raced = useRacedFetch()
    const seen = handlers()
    await raced.run(() => Promise.resolve('一'), seen)
    expect(seen.ok).toHaveBeenCalledWith('一')
    expect(seen.settled).toHaveBeenCalledTimes(1)
  })

  /** 验证较早请求晚返回时忽略其结果且不触发结束回调。 */
  it('慢的那次后返回时整个丢弃', async () => {
    const raced = useRacedFetch()
    const slow = deferred()
    const first = handlers()
    const second = handlers()
    const pending = raced.run(() => slow.promise, first)
    await raced.run(() => Promise.resolve('新'), second)
    slow.resolve('旧')
    await pending
    expect(second.ok).toHaveBeenCalledWith('新')
    expect(first.ok).not.toHaveBeenCalled()
    expect(first.settled).not.toHaveBeenCalled()
  })

  /** 验证被新请求覆盖的旧请求失败时不触发失败回调。 */
  it('被顶掉的那次连失败回调也不走', async () => {
    const raced = useRacedFetch()
    const first = handlers()
    /** 拒绝当前模拟异步请求。 */
    let reject: (error: Error) => void = () => {}
    const failing = new Promise<string>((_ok, no) => (reject = no))
    const pending = raced.run(() => failing, first)
    await raced.run(() => Promise.resolve('新'), handlers())
    reject(new Error('晚到的失败'))
    await pending
    expect(first.fail).not.toHaveBeenCalled()
  })

  /** 验证取消后仍在途的请求返回时不再触发任何回调。 */
  it('作废之后，在飞的那次不许再写状态', async () => {
    const raced = useRacedFetch()
    const slow = deferred()
    const seen = handlers()
    const pending = raced.run(() => slow.promise, seen)
    raced.cancel()
    slow.resolve('卸载后才回来的')
    await pending
    expect(seen.ok).not.toHaveBeenCalled()
    expect(seen.settled).not.toHaveBeenCalled()
  })

  /** 验证调用取消会中止当前在途请求的中止信号。 */
  it('作废会中止在飞那次的信号', async () => {
    const raced = useRacedFetch()
    const seen: AbortSignal[] = []
    const slow = deferred()
    const pending = raced.run((given) => {
      seen.push(given)
      return slow.promise
    }, handlers())
    expect(seen[0]?.aborted).toBe(false)
    raced.cancel()
    expect(seen[0]?.aborted).toBe(true)
    slow.resolve('无所谓')
    await pending
  })

  /** 验证发起新请求会中止前一次请求的中止信号。 */
  it('后一次会中止前一次的信号', async () => {
    const raced = useRacedFetch()
    const seen: AbortSignal[] = []
    const slow = deferred()
    const pending = raced.run((given) => {
      seen.push(given)
      return slow.promise
    }, handlers())
    await raced.run(() => Promise.resolve('新'), handlers())
    expect(seen[0]?.aborted).toBe(true)
    slow.resolve('旧')
    await pending
  })

  /** 验证取消后再次发起请求仍可正常完成并触发成功回调。 */
  it('作废之后仍可重新发起', async () => {
    const raced = useRacedFetch()
    raced.cancel()
    const seen = handlers()
    await raced.run(() => Promise.resolve('重来'), seen)
    expect(seen.ok).toHaveBeenCalledWith('重来')
  })
})
