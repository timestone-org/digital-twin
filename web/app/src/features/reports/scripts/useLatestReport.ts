/** @fileoverview 大屏最新报告自动刷新、只读原件拉取、页面隐藏停拍与竞态防护。 */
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

export interface ReportView extends LatestReport {
  blob: Blob
  warnings: string[]
  /** 兼容读取字段（与 RenderOut.warnings 同源，避免再打多 MB 详情接口）。 */
  detail: { warnings: string[] }
}

function readableError(caught: unknown): string {
  if (caught instanceof Error && caught.name === 'Error' && caught.message) {
    return caught.message
  }
  return describeError(caught)
}

/** 当前生成记录未改变时沿用已取得的原件与字节，避免 30s 轮询反复下载同一份 Word。 */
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

function createReportPoller(opts: {
  seconds: () => number
  allowed: () => boolean
  autoRefresh: () => boolean
  canTick: () => boolean
  onTick: () => void
}) {
  let timer: ReturnType<typeof setInterval> | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined

  function stopPoll(): void {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }

  function clearDebounce(): void {
    if (debounce !== undefined) {
      clearTimeout(debounce)
      debounce = undefined
    }
  }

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

  function scheduleDebounced(run: () => void, ms = 200): void {
    clearDebounce()
    debounce = setTimeout(() => {
      debounce = undefined
      run()
    }, ms)
  }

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

  function dispose(): void {
    stopPoll()
    clearDebounce()
    if (typeof globalThis.document !== 'undefined') {
      globalThis.document.removeEventListener('visibilitychange', onVisibility)
    }
  }

  return { startPoll, stopPoll, clearDebounce, scheduleDebounced, dispose }
}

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

/** 最新报告的状态、显式刷新与带可见性停拍的后台轮询。 */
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

export type LatestReportRecord = ReportRender
