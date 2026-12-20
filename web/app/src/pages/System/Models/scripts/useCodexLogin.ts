/** @fileoverview 管理供应商设备码登录状态与流程控制。 */
import { onScopeDispose, ref, type Ref } from 'vue'
import type {
  LlmCredential,
  LlmDeviceLoginPoll,
  LlmDeviceLoginStart,
} from '@dt/contracts'

import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  forgetCredential,
  pollDeviceLogin,
  readCredential,
  startDeviceLogin,
} from '@/api/llmProviders'

const FALLBACK_INTERVAL_S = 5 // 未返回间隔时的默认等待秒数

/** 设备码登录状态与操作句柄。 */
export interface CodexLogin {
  status: Ref<LlmCredential | null>
  /** 待用户确认的登录会话信息。 */
  pending: Ref<LlmDeviceLoginStart | null>
  isBusy: Ref<boolean>
  error: Ref<string>
  refresh: () => Promise<void>
  begin: () => Promise<void>
  cancel: () => void
  signOut: () => Promise<void>
}

/** 登录状态检查调度控制器。 */
interface Polling {
  startAt: (ref_: string, seconds: number) => void
  stop: () => void
}

/**
 * 创建登录状态检查调度控制器。
 * @param target 目标状态引用与成功回调
 */
function createPolling(target: PollTarget): Polling {
  const raced = useRacedFetch()
  let timer: ReturnType<typeof setTimeout> | null = null

  /** 停止当前的登录状态检查。 */
  function stop(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
    raced.cancel()
  }

  /**
   * 安排指定秒数后的登录状态检查。
   * @param ref_ 登录会话标识
   * @param seconds 等待秒数
   */
  function startAt(ref_: string, seconds: number): void {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(
      () => {
        timer = null
        void raced.run<LlmDeviceLoginPoll>(
          (signal) => pollDeviceLogin(target.providerRef(), ref_, signal),
          {
            ok: (polled) => {
              if (!polled.is_done) {
                startAt(ref_, polled.interval_s || FALLBACK_INTERVAL_S)
                return
              }
              target.status.value = polled.credential
              target.pending.value = null
              target.onConnected?.()
            },
            fail: (caught) => {
              target.error.value = describe(caught)
              target.pending.value = null
            },
            settled: () => undefined,
          },
        )
      },
      Math.max(seconds, 1) * 1000,
    )
  }

  return { startAt, stop }
}

/** 轮询控制器写入的状态与回调目标。 */
interface PollTarget {
  providerRef: () => string
  status: Ref<LlmCredential | null>
  pending: Ref<LlmDeviceLoginStart | null>
  error: Ref<string>
  onConnected: (() => void) | undefined
}

/**
 * 创建指定供应商的设备码登录状态管理器。
 * @param providerRef 获取供应商 ID 的函数
 * @param onConnected 登录成功后的回调
 */
export function useCodexLogin(
  providerRef: () => string,
  onConnected?: () => void,
): CodexLogin {
  const status = ref<LlmCredential | null>(null)
  const pending = ref<LlmDeviceLoginStart | null>(null)
  const isBusy = ref(false)
  const error = ref('')

  const polling = createPolling({
    providerRef,
    status,
    pending,
    error,
    onConnected,
  })
  let disposed = false
  let flowGeneration = 0

  onScopeDispose(() => {
    disposed = true
    flowGeneration += 1
    polling.stop()
  })

  /** 发起新的设备码登录流程。 */
  async function begin(): Promise<void> {
    const mine = ++flowGeneration
    polling.stop()
    await guarded({ isBusy, error }, async () => {
      const started = await startDeviceLogin(providerRef())
      if (disposed || mine !== flowGeneration) return
      pending.value = started
      polling.startAt(started.ref, started.interval_s)
    })
  }

  /** 查询并更新当前供应商的登录凭证状态。 */
  async function readStatus(): Promise<void> {
    status.value = await readCredential(providerRef())
  }

  return {
    status,
    pending,
    isBusy,
    error,
    refresh: () => guarded({ isBusy, error }, readStatus),
    begin,
    cancel: () => {
      flowGeneration += 1
      polling.stop()
      pending.value = null
    },
    signOut: () => {
      flowGeneration += 1
      polling.stop()
      pending.value = null
      return guarded({ isBusy, error }, async () => {
        await forgetCredential(providerRef())
        status.value = null
        await readStatus()
      })
    },
  }
}

/**
 * 执行异步操作并统一维护加载状态与错误文案。
 * @param flags 加载与错误状态引用
 * @param action 待执行的异步操作
 */
async function guarded(
  flags: { isBusy: Ref<boolean>; error: Ref<string> },
  action: () => Promise<void>,
): Promise<void> {
  flags.isBusy.value = true
  flags.error.value = ''
  try {
    await action()
  } catch (caught) {
    flags.error.value = describe(caught)
  } finally {
    flags.isBusy.value = false
  }
}

/**
 * 将操作异常转换为可展示的错误文案。
 * @param caught 捕获的异常对象
 */
function describe(caught: unknown): string {
  return caught instanceof Error ? caught.message : '模型账号操作失败'
}
