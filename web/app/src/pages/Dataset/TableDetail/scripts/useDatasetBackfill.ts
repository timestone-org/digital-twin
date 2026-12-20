/** @fileoverview 台账历史桶回填任务的状态管理、进度查询与操作组合。 */
import { onBeforeUnmount, ref, watch } from 'vue'
import type { DatasetBackfillJob, DatasetTable } from '@dt/contracts'
import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import type { BackfillState } from './backfillState'
import { useBackfillActions } from './useBackfillActions'

/** 创建初始空白的回填任务状态。 */
function createState(): BackfillState {
  return {
    isOpen: ref(false),
    job: ref<DatasetBackfillJob | null>(null),
    since: ref(''),
    until: ref(''),
    loading: ref(false),
    busy: ref(false),
    uncertain: ref(false),
    error: ref<string | null>(null),
    notice: ref<string | null>(null),
  }
}

/** 回填任务进度读取上下文。 */
interface ReadContext {
  table: () => DatasetTable
  state: BackfillState
  raced: RacedFetch
  timer: ReturnType<typeof setTimeout> | null
  disposed: boolean
}

/**
 * 停止下一次回填进度自动查询。
 * @param ctx 读取上下文
 */
function stopPolling(ctx: ReadContext): void {
  if (ctx.timer !== null) clearTimeout(ctx.timer)
  ctx.timer = null
}

/**
 * 按当前面板与任务状态安排下一次进度查询。
 * @param ctx 读取上下文
 */
function schedule(ctx: ReadContext): void {
  stopPolling(ctx)
  const { isOpen, job, uncertain, busy } = ctx.state
  if (
    !ctx.disposed &&
    isOpen.value &&
    job.value?.status === 'running' &&
    !uncertain.value &&
    !busy.value
  ) {
    ctx.timer = setTimeout(() => {
      void refresh(ctx)
    }, 2000)
  }
}

/**
 * 查询当前台账的历史桶回填任务进度。
 * @param ctx 读取上下文
 */
async function refresh(ctx: ReadContext): Promise<void> {
  if (
    ctx.disposed ||
    ctx.table().collect_mode !== 'aggregate' ||
    ctx.state.busy.value
  )
    return
  stopPolling(ctx)
  const { loading, job, error, uncertain, notice } = ctx.state
  loading.value = true
  await ctx.raced.run(
    (signal) => dataset.getDatasetBackfill(ctx.table().id, signal),
    {
      ok: (result) => {
        job.value = result
        error.value = null
        uncertain.value = false
        if (result === null) notice.value = '当前没有保留的回填任务。'
      },
      fail: (caught) => {
        error.value = `进度读取失败：${describeError(caught)}。请手动刷新核查。`
        uncertain.value = true
      },
      settled: () => {
        loading.value = false
        schedule(ctx)
      },
    },
  )
}

/**
 * 绑定台账切换、面板开关及卸载清理生命周期。
 * @param ctx 读取上下文
 */
function installLifecycle(ctx: ReadContext): void {
  const { isOpen, job, since, until, error, notice, uncertain, loading } =
    ctx.state
  watch(
    () => `${ctx.table().id}:${ctx.table().collect_mode}`,
    () => {
      ctx.raced.cancel()
      stopPolling(ctx)
      job.value = null
      since.value = ''
      until.value = ''
      error.value = null
      notice.value = null
      uncertain.value = false
      loading.value = false
      isOpen.value = false
      void refresh(ctx)
    },
    { immediate: true },
  )
  watch(isOpen, (open) => {
    if (open) void refresh(ctx)
    else {
      ctx.raced.cancel()
      stopPolling(ctx)
      loading.value = false
    }
  })
  onBeforeUnmount(() => {
    ctx.disposed = true
    ctx.raced.cancel()
    stopPolling(ctx)
  })
}

/**
 * 创建指定台账的历史桶回填面板状态与操作。
 * @param table 获取当前台账的函数
 */
export function useDatasetBackfill(table: () => DatasetTable) {
  const state = createState()
  const ctx: ReadContext = {
    table,
    state,
    raced: useRacedFetch(),
    timer: null,
    disposed: false,
  }
  /** 刷新当前台账的回填任务进度。 */
  const refreshTask = () => refresh(ctx)
  const actions = useBackfillActions(table, {
    ...state,
    refresh: refreshTask,
    schedule: () => schedule(ctx),
    stopPolling: () => stopPolling(ctx),
    cancelRead: ctx.raced.cancel,
    isAlive: () => !ctx.disposed,
  })
  installLifecycle(ctx)
  return { ...state, ...actions, refresh: refreshTask }
}
