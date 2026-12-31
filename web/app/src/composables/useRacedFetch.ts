/** @fileoverview 提供异步请求竞态防护，仅允许最新一次有效请求回调生效，并支持主动取消在途请求。 */

/** 竞态请求的回调集合。 */
export interface RacedHandlers<TResult> {
  ok: (result: TResult) => void
  fail: (caught: unknown) => void
  /** 无论成败都会调用，仅在当前请求仍为最新一次时触发。 */
  settled: () => void
}

/** 竞态防护控制器接口。 */
export interface RacedFetch {
  /** 发起一次受竞态防护的请求。 */
  run: <TResult>(
    task: (signal: AbortSignal) => Promise<TResult>,
    handlers: RacedHandlers<TResult>,
  ) => Promise<void>
  /** 取消在途请求并忽略其后续结果。 */
  cancel: () => void
}

/** 创建异步请求竞态防护控制器。 */
export function useRacedFetch(): RacedFetch {
  let sequence = 0
  let inFlight: AbortController | null = null

  /** 中止旧请求并开启新的请求序号。 */
  function claim(): AbortController {
    inFlight?.abort()
    sequence += 1
    const controller = new AbortController()
    inFlight = controller
    return controller
  }

  /**
   * 发起受竞态防护的异步请求。
   * @param task 接收中止信号的异步任务
   * @param handlers 结果、错误与结束回调
   */
  async function run<TResult>(
    task: (signal: AbortSignal) => Promise<TResult>,
    handlers: RacedHandlers<TResult>,
  ): Promise<void> {
    const controller = claim()
    const mine = sequence
    try {
      const result = await task(controller.signal)
      if (mine === sequence) handlers.ok(result)
    } catch (caught) {
      if (mine === sequence) handlers.fail(caught)
    } finally {
      if (mine === sequence) handlers.settled()
    }
  }

  /** 取消当前在途请求并忽略其后续结果。 */
  function cancel(): void {
    inFlight?.abort()
    inFlight = null
    sequence += 1
  }

  return { run, cancel }
}
