/** @fileoverview 验证忙时轮询的防重叠触发、终态停止与卸载清理行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'

import { useBusyPolling, type BusyPolling } from '@/composables/useBusyPolling'

const INTERVAL_MS = 1000 // 测试轮询间隔毫秒数

/**
 * 在测试组件中挂载忙时轮询控制器。
 * @param refresh 轮询刷新回调
 */
function mountPolling(refresh: () => Promise<void>): {
  polling: BusyPolling
  unmount: () => void
} {
  let polling: BusyPolling | null = null
  const wrapper = mount(
    defineComponent({
      /** 创建忙时轮询实例。 */
      setup() {
        polling = useBusyPolling(refresh, INTERVAL_MS)
        return () => null
      },
    }),
  )
  if (polling === null) throw new Error('轮询没有装上')
  return { polling, unmount: () => wrapper.unmount() }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** 验证忙时轮询的调度与生命周期控制。 */
describe('useBusyPolling', () => {
  /** 验证忙时按间隔触发且重复同步不叠加定时器。 */
  it('忙时按间隔刷新，重复 sync 不叠定时器', async () => {
    const refresh = vi.fn(() => Promise.resolve())
    const { polling } = mountPolling(refresh)

    polling.sync(true)
    polling.sync(true)
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 2)

    expect(refresh).toHaveBeenCalledTimes(2)
  })

  /** 验证前次刷新未完成时跳过当前周期并在完成后恢复。 */
  it('上一次没回来就跳过这一拍，回来后恢复', async () => {
    /** 占位完成函数。 */
    let finish: () => void = () => undefined
    const refresh = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      .mockResolvedValue(undefined)
    const { polling } = mountPolling(refresh)
    polling.sync(true)

    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3)
    expect(refresh).toHaveBeenCalledOnce()

    finish()
    await vi.advanceTimersByTimeAsync(INTERVAL_MS)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  /** 验证进入终态后停止继续轮询。 */
  it('到终态停表', async () => {
    const refresh = vi.fn(() => Promise.resolve())
    const { polling } = mountPolling(refresh)
    polling.sync(true)

    polling.sync(false)
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3)

    expect(refresh).not.toHaveBeenCalled()
  })

  /** 验证组件卸载后停止轮询并拒绝重新启动。 */
  it('卸载时停表，卸载后再 sync 也不起表', async () => {
    const refresh = vi.fn(() => Promise.resolve())
    const { polling, unmount } = mountPolling(refresh)
    polling.sync(true)

    unmount()
    polling.sync(true)
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 3)

    expect(refresh).not.toHaveBeenCalled()
    expect(polling.isDisposed()).toBe(true)
  })
})
