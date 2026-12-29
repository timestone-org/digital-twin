/**
 * @fileoverview 验证跨标签会话互斥锁在可用、不可用及异常场景下的任务执行行为。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { withSessionLock } from '@/features/auth/sessionLock'

/**
 * 替换测试环境中的锁对象。
 * @param value 要注入的锁对象或替身值
 */
function stubLocks(value: unknown): void {
  Object.defineProperty(navigator, 'locks', { value, configurable: true })
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'locks')
})

/** 校验会话互斥锁任务执行与异常兜底行为。 */
describe('withSessionLock', () => {
  /** 验证锁能力缺失时任务仍可执行并返回结果。 */
  it('没有 Web Locks 时直接执行', async () => {
    stubLocks(undefined)
    await expect(withSessionLock(() => Promise.resolve('done'))).resolves.toBe(
      'done',
    )
  })

  /** 验证锁对象形态无效时任务仍可执行并返回结果。 */
  it('happy-dom 那种不是 LockManager 的替身也当没有', async () => {
    stubLocks('not-a-lock-manager')
    await expect(withSessionLock(() => Promise.resolve(1))).resolves.toBe(1)
  })

  /** 验证锁能力可用时通过锁请求执行任务并返回结果。 */
  it('有 Web Locks 时任务跑在锁内并回传结果', async () => {
    const request = vi.fn(
      async (_name: string, _options: unknown, callback: () => unknown) =>
        await callback(),
    )
    stubLocks({ request })
    await expect(withSessionLock(() => Promise.resolve('v'))).resolves.toBe('v')
    expect(request).toHaveBeenCalledWith(
      'dt.auth.refresh',
      expect.objectContaining({ signal: expect.anything() }),
      expect.any(Function),
    )
  })

  /** 验证任务自身异常会原样抛出且仅执行一次。 */
  it('任务自己抛的错原样抛出，不会被重跑一遍', async () => {
    stubLocks({
      request: async (
        _name: string,
        _options: unknown,
        callback: () => unknown,
      ) => await callback(),
    })
    const task = vi.fn(() => Promise.reject(new Error('boom')))
    await expect(withSessionLock(task)).rejects.toThrow('boom')
    expect(task).toHaveBeenCalledTimes(1)
  })

  /** 验证获取锁失败或超时时任务仍仅执行一次并返回结果。 */
  it('等锁超时就自己上——持锁标签被冻结时不能干等', async () => {
    stubLocks({
      request: () => Promise.reject(new DOMException('timeout', 'AbortError')),
    })
    const task = vi.fn(() => Promise.resolve('fallback'))
    await expect(withSessionLock(task)).resolves.toBe('fallback')
    expect(task).toHaveBeenCalledTimes(1)
  })

  /** 验证锁请求直接返回而未触发回调时仍回退执行任务。 */
  it('锁请求未执行回调时仍回退执行任务', async () => {
    stubLocks({
      request: () => Promise.resolve(undefined),
    })
    const task = vi.fn(() => Promise.resolve('direct'))
    await expect(withSessionLock(task)).resolves.toBe('direct')
    expect(task).toHaveBeenCalledTimes(1)
  })

  /** 验证任务成功后锁释放异常不会覆盖任务结果。 */
  it('锁释放阶段的错误不该盖掉已经成功的任务', async () => {
    stubLocks({
      request: async (
        _name: string,
        _options: unknown,
        callback: () => unknown,
      ) => {
        await callback()
        throw new DOMException('released', 'AbortError')
      },
    })
    const task = vi.fn(() => Promise.resolve('x'))
    await expect(withSessionLock(task)).resolves.toBe('x')
    expect(task).toHaveBeenCalledTimes(1)
  })
})
