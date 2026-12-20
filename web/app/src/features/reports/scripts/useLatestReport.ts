/** @fileoverview 管理大屏最新报告的自动刷新、只读原件拉取、页面隐藏停拍与竞态防护。 */
import type { ReportRender } from '@dt/contracts'
import {
  computed,
  getCurrentInstance,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
} from 'vue'
import { previewReportFile } from '@/api/reports'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import { useWorkspacePage } from '@/features/workspace/context'
import {
  findLatestReport,
  type LatestReport,
  type ReportLatestOrder,
} from './latestReport'

/** 最新报告视图数据及告警信息。 */
export interface ReportView extends LatestReport {
  blob: Blob
  warnings: string[]
  /** 与 warnings 同源的兼容字段。 */
  detail: { warnings: string[] }
}

/**
 * 将未知错误转换为可读提示文案。
 * @param caught 捕获的错误对象
 */
function readableError(caught: unknown): string {
  if (caught instanceof Error && caught.name === 'Error' && caught.message) {
    return caught.message
  }
  return describeError(caught)
}

/**
 * 获取最新报告元数据并在记录变更时拉取报告原件。
 * @param code 模板编码
 * @param orderBy 排序口径
 * @param current 当前已加载的报告视图
 * @param signal 请求中止信号
 */
async function loadReport(
  code: string,
  orderBy: ReportLatestOrder,
  current: ReportView | null,
  signal: AbortSignal,
): Promise<ReportView | null> {
  const latest = await findLatestReport(code, signal, orderBy)
  signal.throwIfAborted()
  if (!latest) return null
  const warnings = latest.record.warnings ?? []
  if (current?.record.id === latest.record.id) {
    return {
      ...latest,
      blob: current.blob,
      warnings,
      detail: { warnings },
    }
  }
  const blob = await previewReportFile(latest.record.id, signal)
  return { ...latest, blob, warnings, detail: { warnings } }
}

/**
 * 判断当前是否满足继续轮询的条件。
 * @param seconds 自动刷新周期（秒）
 * @param allowed 是否允许查看报告
 * @param autoRefresh 是否启用自动刷新
 */
function shouldPoll(
  seconds: number,
  allowed: boolean,
  autoRefresh: boolean,
): boolean {
  if (seconds <= 0 || !allowed || !autoRefresh) return false
  return (
    typeof globalThis.document === 'undefined' || !globalThis.document.hidden
  )
}

/**
 * 创建带页面可见性感知的报告轮询控制器。
 * @param opts 轮询周期、权限与回调配置
 */
function createReportPoller(opts: {
  seconds: () => number
  allowed: () => boolean
  autoRefresh: () => boolean
  canTick: () => boolean
  onTick: () => void
}) {
  let timer: ReturnType<typeof setInterval> | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined

  /** 停止当前定时轮询。 */
  function stopPoll(): void {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }

  /** 取消待执行的防抖任务。 */
  function clearDebounce(): void {
    if (debounce !== undefined) {
      clearTimeout(debounce)
      debounce = undefined
    }
  }

  /** 按当前配置启动或重启定时轮询。 */
  function startPoll(): void {
    stopPoll()
    if (!shouldPoll(opts.seconds(), opts.allowed(), opts.autoRefresh())) return
    timer = setInterval(
      () => {
        if (opts.canTick()) opts.onTick()
      },
      Math.max(10, opts.seconds()) * 1000,
    )
  }

  /**
   * 延迟执行指定回调并取消上一次待执行任务。
   * @param run 待执行回调
   * @param ms 延迟毫秒数
   */
  function scheduleDebounced(run: () => void, ms = 200): void {
    clearDebounce()
    debounce = setTimeout(() => {
      debounce = undefined
      run()
    }, ms)
  }

  /** 响应页面可见性变化并切换轮询状态。 */
  function onVisibility(): void {
    if (globalThis.document.hidden) {
      stopPoll()
      return
    }
    if (opts.allowed() && opts.autoRefresh() && opts.seconds() > 0) {
      opts.onTick()
      startPoll()
    }
  }

  if (typeof globalThis.document !== 'undefined') {
    globalThis.document.addEventListener('visibilitychange', onVisibility)
  }

  /** 停止轮询并释放事件监听。 */
  function dispose(): void {
    stopPoll()
    clearDebounce()
    if (typeof globalThis.document !== 'undefined') {
      globalThis.document.removeEventListener('visibilitychange', onVisibility)
    }
  }

  return { startPoll, stopPoll, clearDebounce, scheduleDebounced, dispose }
}

/** 追踪当前页面是否处于激活状态。 */
function usePageActive(): ComputedRef<boolean> {
  const workspacePage =
    getCurrentInstance() !== null ? useWorkspacePage() : null
  const isKeepAliveActive = ref(true)
  if (getCurrentInstance() !== null) {
    onActivated(() => {
      isKeepAliveActive.value = true
    })
    onDeactivated(() => {
      isKeepAliveActive.value = false
    })
  }
  return computed(
    () => isKeepAliveActive.value && workspacePage?.active.value !== false,
  )
}

/**
 * 管理大屏最新报告的加载状态、手动刷新与自动轮询。
 * @param code 模板编码读取函数
 * @param seconds 自动刷新周期（秒）读取函数
 * @param allowed 允许查看报告状态读取函数
 * @param orderBy 排序口径读取函数
 * @param autoRefreshEnabled 是否启用自动刷新读取函数
 */
export function useLatestReport(
  code: () => string,
  seconds: () => number,
  allowed: () => boolean,
  orderBy: () => ReportLatestOrder = () => 'period',
  autoRefreshEnabled: () => boolean = () => true,
) {
  const document = shallowRef<ReportView | null>(null)
  const loading = ref(false)
  const polling = ref(false)
  const error = ref('')
  const raced = useRacedFetch()
  const isPageActive = usePageActive()
  let hasInitialized = false

  /**
   * 发起一次最新报告拉取并更新加载状态。
   * @param silent 是否为静默刷新
   */
  async function runFetch(silent: boolean): Promise<void> {
    if (!allowed() || !isPageActive.value) return
    if (silent) polling.value = true
    else {
      loading.value = true
      error.value = ''
    }
    await raced.run(
      (signal) => loadReport(code(), orderBy(), document.value, signal),
      {
        ok: (value) => {
          document.value = value
          error.value = ''
        },
        fail: (caught) => {
          error.value = readableError(caught)
        },
        settled: () => {
          loading.value = false
          polling.value = false
        },
      },
    )
  }

  /** 手动刷新最新报告。 */
  const reload = async (): Promise<void> => runFetch(false)
  const poller = createReportPoller({
    seconds,
    allowed,
    autoRefresh: () => autoRefreshEnabled() && isPageActive.value,
    canTick: () =>
      !loading.value && !polling.value && allowed() && isPageActive.value,
    onTick: () => void runFetch(true),
  })

  watch(isPageActive, (active) => {
    if (!active) {
      poller.stopPoll()
      poller.clearDebounce()
      raced.cancel()
      loading.value = false
      polling.value = false
      return
    }
    if (allowed()) poller.startPoll()
  })

  watch(
    [code, orderBy, allowed],
    ([nextCode, nextOrder, nextAllowed], previous) => {
      poller.stopPoll()
      poller.clearDebounce()
      raced.cancel()
      document.value = null
      error.value = ''
      loading.value = false
      polling.value = false
      if (!nextAllowed || !isPageActive.value) return
      const isInitial = !hasInitialized
      hasInitialized = true
      const isSameSource =
        isInitial || (previous?.[0] === nextCode && previous?.[1] === nextOrder)
      if (isSameSource) void runFetch(false)
      else poller.scheduleDebounced(() => void runFetch(false))
      poller.startPoll()
    },
    { immediate: true },
  )

  watch(
    [seconds, autoRefreshEnabled, allowed, isPageActive],
    () => poller.startPoll(),
    {
      immediate: true,
    },
  )

  onBeforeUnmount(() => {
    poller.dispose()
    raced.cancel()
  })

  return { document, loading, error, reload }
}

/** 最新报告记录类型别名。 */
export type LatestReportRecord = ReportRender
