/**
 * @fileoverview 设备码登录那一段状态。
 *
 * 守三条只有出事才看得见的规矩：轮询间隔必须用**返回值里那个**
 * （上游让慢下来时它会变大，照原间隔接着打的话被限流的是整台机器）、
 * 作用域销毁要把定时器停掉（不停的话离开这一页之后它还在打）、
 * 以及连点两下「登录」时前一次立刻作废（不作废的话界面在两个用户码之间来回跳）。
 */
import { effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/llmProviders', () => ({
  startDeviceLogin: vi.fn(),
  pollDeviceLogin: vi.fn(),
  readCredential: vi.fn(),
  forgetCredential: vi.fn(),
}))

const api = await import('@/api/llmProviders')
/** 目录里那一路订阅账号的 id；登录接口认的就是它 */
const PROVIDER_REF = '8f0c1e3a-0000-7000-8000-000000000006'

const { useCodexLogin } =
  await import('@/pages/System/Models/scripts/useCodexLogin')

function started(ref_ = 'r1', interval = 5) {
  return {
    ref: ref_,
    user_code: 'ABCD-1234',
    verification_uri: 'https://example.test/activate',
    interval_s: interval,
    expires_in_s: 900,
  }
}

function connected() {
  return {
    provider_id: PROVIDER_REF,
    is_connected: true,
    account_label: '…a1b2c3',
    plan_label: 'plus',
    expires_at: null,
    last_refresh_at: null,
    last_error: null,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(api.readCredential).mockResolvedValue(null)
})

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('设备码登录', () => {
  it('开了头就把用户码摆出来，并按上游给的间隔问', async () => {
    vi.mocked(api.startDeviceLogin).mockResolvedValue(started('r1', 7))
    vi.mocked(api.pollDeviceLogin).mockResolvedValue({
      is_done: false,
      interval_s: 7,
      credential: null,
    })
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await login?.begin()

    expect(login?.pending.value?.user_code).toBe('ABCD-1234')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(api.pollDeviceLogin).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_500)
    expect(api.pollDeviceLogin).toHaveBeenCalledOnce()
    scope.stop()
  })

  it('上游让慢下来时下一次就隔得更久', async () => {
    vi.mocked(api.startDeviceLogin).mockResolvedValue(started('r1', 2))
    vi.mocked(api.pollDeviceLogin).mockResolvedValue({
      is_done: false,
      interval_s: 9,
      credential: null,
    })
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await login?.begin()

    await vi.advanceTimersByTimeAsync(2_500)
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(1)
    // 还按 2 秒打的话这里就该有第二次了——而那会把整台机器打进限流
    await vi.advanceTimersByTimeAsync(3_000)
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('登好了回调 onConnected，让页面刷新「当前生效」', async () => {
    vi.mocked(api.startDeviceLogin).mockResolvedValue(started())
    vi.mocked(api.pollDeviceLogin).mockResolvedValue({
      is_done: true,
      interval_s: 5,
      credential: connected(),
    })
    const onConnected = vi.fn()
    const scope = effectScope()
    const login = scope.run(() =>
      useCodexLogin(() => PROVIDER_REF, onConnected),
    )
    await login?.begin()

    await vi.advanceTimersByTimeAsync(6_000)
    expect(onConnected).toHaveBeenCalledOnce()
    scope.stop()
  })

  it('登好了就收摊，不再接着问', async () => {
    vi.mocked(api.startDeviceLogin).mockResolvedValue(started())
    vi.mocked(api.pollDeviceLogin).mockResolvedValue({
      is_done: true,
      interval_s: 5,
      credential: connected(),
    })
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await login?.begin()

    await vi.advanceTimersByTimeAsync(6_000)
    expect(login?.status.value?.is_connected).toBe(true)
    expect(login?.pending.value).toBeNull()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(api.pollDeviceLogin).toHaveBeenCalledOnce()
    scope.stop()
  })

  it('连点两下登录时，前一次立刻作废', async () => {
    vi.mocked(api.startDeviceLogin)
      .mockResolvedValueOnce(started('r1'))
      .mockResolvedValueOnce(started('r2'))
    vi.mocked(api.pollDeviceLogin).mockResolvedValue({
      is_done: false,
      interval_s: 5,
      credential: null,
    })
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await login?.begin()
    await login?.begin()

    await vi.advanceTimersByTimeAsync(6_000)
    // 两条轮询都在的话，界面会在两个用户码之间来回跳
    expect(api.pollDeviceLogin).toHaveBeenCalledOnce()
    expect(vi.mocked(api.pollDeviceLogin).mock.calls[0]?.[1]).toBe('r2')
    scope.stop()
  })

  it('作用域销毁之后定时器不再打', async () => {
    vi.mocked(api.startDeviceLogin).mockResolvedValue(started())
    vi.mocked(api.pollDeviceLogin).mockResolvedValue({
      is_done: false,
      interval_s: 5,
      credential: null,
    })
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await login?.begin()
    scope.stop()

    await vi.advanceTimersByTimeAsync(30_000)
    expect(api.pollDeviceLogin).not.toHaveBeenCalled()
  })

  it('开头就失败时说出来，并且不留一个转着圈的框', async () => {
    vi.mocked(api.startDeviceLogin).mockRejectedValue(new Error('上游连不上'))
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await login?.begin()

    expect(login?.error.value).toBe('上游连不上')
    expect(login?.pending.value).toBeNull()
    scope.stop()
  })

  it('取消把那一屏收掉，也不再接着问', async () => {
    vi.mocked(api.startDeviceLogin).mockResolvedValue(started())
    vi.mocked(api.pollDeviceLogin).mockResolvedValue({
      is_done: false,
      interval_s: 5,
      credential: null,
    })
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await login?.begin()
    login?.cancel()

    expect(login?.pending.value).toBeNull()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(api.pollDeviceLogin).not.toHaveBeenCalled()
    scope.stop()
  })

  it('读一次登录态', async () => {
    vi.mocked(api.readCredential).mockResolvedValue(connected())
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await login?.refresh()

    expect(login?.status.value?.account_label).toBe('…a1b2c3')
    scope.stop()
  })

  it('退出登录之后手上那份状态立刻作废', async () => {
    vi.mocked(api.forgetCredential).mockResolvedValue(undefined)
    vi.mocked(api.readCredential).mockResolvedValue(null)
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    if (login !== undefined) login.status.value = connected()
    await login?.signOut()

    expect(api.forgetCredential).toHaveBeenCalledWith(PROVIDER_REF)
    expect(login?.status.value).toBeNull()
    scope.stop()
  })

  it('退出登录失败时说出来，不假装退成了', async () => {
    vi.mocked(api.forgetCredential).mockRejectedValue(new Error('删不掉'))
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    if (login !== undefined) login.status.value = connected()
    await login?.signOut()

    expect(login?.error.value).toBe('删不掉')
    expect(login?.status.value).not.toBeNull()
    scope.stop()
  })

  it('轮询中途出错时把话说出来，并把那一屏收掉', async () => {
    vi.mocked(api.startDeviceLogin).mockResolvedValue(started())
    vi.mocked(api.pollDeviceLogin).mockRejectedValue(new Error('上游拒了'))
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await login?.begin()

    await vi.advanceTimersByTimeAsync(6_000)
    expect(login?.error.value).toBe('上游拒了')
    expect(login?.pending.value).toBeNull()
    scope.stop()
  })

  it('取消登录时在途轮询中止或晚到结果不污染错误与连接态', async () => {
    vi.mocked(api.startDeviceLogin).mockResolvedValue(started('r1', 2))
    let rejectPoll: ((reason: unknown) => void) | undefined
    vi.mocked(api.pollDeviceLogin).mockImplementationOnce(
      (_id, _ref, signal) =>
        new Promise((_resolve, reject) => {
          rejectPoll = reject
          signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    )
    const onConnected = vi.fn()
    const scope = effectScope()
    const login = scope.run(() =>
      useCodexLogin(() => PROVIDER_REF, onConnected),
    )
    await login?.begin()

    await vi.advanceTimersByTimeAsync(2_500)
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(1)
    login?.cancel()
    rejectPoll?.(new DOMException('Aborted', 'AbortError'))
    await Promise.resolve()
    await Promise.resolve()

    expect(login?.error.value).toBe('')
    expect(login?.status.value).toBeNull()
    expect(onConnected).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('退出登录会立即中止在途设备码轮询，晚到成功回执不能覆盖退出态', async () => {
    vi.mocked(api.startDeviceLogin).mockResolvedValue(started('r1', 2))
    let resolvePoll:
      | ((value: Awaited<ReturnType<typeof api.pollDeviceLogin>>) => void)
      | undefined
    vi.mocked(api.pollDeviceLogin).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePoll = resolve
        }),
    )
    vi.mocked(api.forgetCredential).mockResolvedValue(undefined)
    const onConnected = vi.fn()
    const scope = effectScope()
    const login = scope.run(() =>
      useCodexLogin(() => PROVIDER_REF, onConnected),
    )
    if (login !== undefined) login.status.value = connected()
    await login?.begin()

    await vi.advanceTimersByTimeAsync(2_500)
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(1)
    await login?.signOut()
    expect(login?.pending.value).toBeNull()
    expect(login?.status.value).toBeNull()

    resolvePoll?.({
      is_done: true,
      interval_s: 5,
      credential: connected(),
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(login?.status.value).toBeNull()
    expect(onConnected).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(api.pollDeviceLogin).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('开始登录尚在途时作用域销毁，回执晚到不会派生孤儿轮询', async () => {
    let resolveStart:
      | ((value: Awaited<ReturnType<typeof api.startDeviceLogin>>) => void)
      | undefined
    vi.mocked(api.startDeviceLogin).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve
        }),
    )
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    const pendingBegin = login?.begin()
    scope.stop()

    resolveStart?.(started('r-orphan', 2))
    await pendingBegin

    expect(login?.pending.value).toBeNull()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(api.pollDeviceLogin).not.toHaveBeenCalled()
  })
})

describe('读登录态', () => {
  it('读失败把原因摆出来，不留一个没人接的拒绝', async () => {
    vi.mocked(api.readCredential).mockRejectedValue(new Error('读不到登录态'))
    const scope = effectScope()
    const login = scope.run(() => useCodexLogin(() => PROVIDER_REF))
    await expect(login?.refresh()).resolves.toBeUndefined()
    expect(login?.error.value).toBe('读不到登录态')
    scope.stop()
  })
})
