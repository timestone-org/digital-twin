/** @fileoverview 台账历史桶回填的启动、取消确认流程与未知结果状态维护。 */
import type { DatasetBackfillJob, DatasetTable } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { useConfirm, type DtConfirmRequest } from '@dt/ui'
import * as dataset from '@/api/dataset'
import { useAuthStore } from '@/stores/auth'
import { applyWriteError, type BackfillState } from './backfillState'
import { backfillRangeProblem, backfillTime } from './backfillView'

/** 回填写操作依赖的读取与生命周期回调集合。 */
interface BackfillActionState extends BackfillState {
  refresh: () => Promise<void>
  schedule: () => void
  stopPolling: () => void
  cancelRead: () => void
  isAlive: () => boolean
}

/** 回填写操作上下文。 */
interface ActionContext {
  table: () => DatasetTable
  state: BackfillActionState
  auth: ReturnType<typeof useAuthStore>
  confirm: ReturnType<typeof useConfirm>
}

/**
 * 判断当前是否允许对指定台账执行回填写操作。
 * @param ctx 写操作上下文
 * @param id 目标台账 ID
 */
function writeAllowed(ctx: ActionContext, id: string): boolean {
  return (
    ctx.state.isAlive() &&
    ctx.table().id === id &&
    ctx.table().collect_mode === 'aggregate' &&
    ctx.auth.can([PERMISSION_CODES.datasetBackfill])
  )
}

/**
 * 判断当前是否允许发起新的回填写操作。
 * @param ctx 写操作上下文
 * @param id 目标台账 ID
 */
function canAct(ctx: ActionContext, id: string): boolean {
  const { loading, busy, uncertain } = ctx.state
  return (
    writeAllowed(ctx, id) && !loading.value && !busy.value && !uncertain.value
  )
}

/**
 * 确认未继续派发写操作时恢复状态并同步当前台账进度。
 * @param ctx 写操作上下文
 * @param id 发起确认时的台账 ID
 */
function releaseUndispatched(ctx: ActionContext, id: string): void {
  const state = ctx.state
  if (!state.isAlive()) return
  state.busy.value = false
  if (ctx.table().id !== id) void state.refresh()
  else state.schedule()
}

/**
 * 判断确认完成后是否允许继续派发写请求。
 * @param ctx 写操作上下文
 * @param id 发起确认时的台账 ID
 * @param agreed 用户是否已确认
 */
function canResume(ctx: ActionContext, id: string, agreed: boolean): boolean {
  if (!agreed) return false
  if (writeAllowed(ctx, id) && ctx.state.isOpen.value) return true
  releaseUndispatched(ctx, id)
  return false
}

/**
 * 执行回填写请求并更新任务状态与提示信息。
 * @param ctx 写操作上下文
 * @param id 目标台账 ID
 * @param action 回填写请求函数
 * @param successNotice 任务仍在运行时展示的提示文案
 */
async function execute(
  ctx: ActionContext,
  id: string,
  action: () => Promise<DatasetBackfillJob>,
  successNotice: string | null = null,
): Promise<void> {
  const state = ctx.state
  let conflict = false
  try {
    const result = await action()
    if (writeAllowed(ctx, id)) {
      state.job.value = result
      state.error.value = null
      state.uncertain.value = false
      state.notice.value = result.status === 'running' ? successNotice : null
    }
  } catch (caught) {
    if (writeAllowed(ctx, id)) conflict = applyWriteError(state, caught)
  } finally {
    if (state.isAlive()) {
      state.busy.value = false
      if (ctx.table().id !== id || conflict) await state.refresh()
      else state.schedule()
    }
  }
}

/**
 * 弹出操作确认框并在等待期间暂停进度更新。
 * @param ctx 写操作上下文
 * @param id 目标台账 ID
 * @param request 确认对话框配置
 */
async function ask(
  ctx: ActionContext,
  id: string,
  request: DtConfirmRequest,
): Promise<boolean> {
  const state = ctx.state
  state.busy.value = true
  state.stopPolling()
  state.cancelRead()
  const agreed = await ctx.confirm.ask(request)
  if (!state.isAlive()) return false
  if (agreed && state.isOpen.value && writeAllowed(ctx, id)) return true
  releaseUndispatched(ctx, id)
  return false
}

/**
 * 校验时间范围并确认后启动历史桶回填任务。
 * @param ctx 写操作上下文
 */
async function start(ctx: ActionContext): Promise<void> {
  const { table, state } = ctx
  const id = table().id
  if (!canAct(ctx, id) || state.job.value?.status === 'running') return
  const input = { since: state.since.value, until: state.until.value }
  state.error.value = backfillRangeProblem(input.since, input.until)
  if (state.error.value !== null) return
  const agreed = await ask(ctx, id, {
    title: '开始历史桶回填？',
    confirmText: '确认开始',
    message: `${table().name}：${backfillTime(input.since)} 至 ${backfillTime(input.until)}（本地时间）。按汇总周期重建历史桶并重算后续公式；可能更新已有自动采集值，人工修正保留。实际范围以后台对齐、裁剪结果为准。`,
  })
  if (!canResume(ctx, id, agreed)) return
  state.notice.value = null
  await execute(ctx, id, () => dataset.startDatasetBackfill(id, input))
}

/**
 * 确认后请求取消当前运行中的回填任务。
 * @param ctx 写操作上下文
 */
async function cancel(ctx: ActionContext): Promise<void> {
  const id = ctx.table().id
  if (!canAct(ctx, id) || ctx.state.job.value?.status !== 'running') return
  const agreed = await ask(ctx, id, {
    title: '取消历史桶回填？',
    confirmText: '确认取消',
    danger: true,
    message: `${ctx.table().name}：将在当前批次结束后取消。已经写入的历史桶会保留，并继续进行后续公式重算。`,
  })
  if (!canResume(ctx, id, agreed)) return
  await execute(
    ctx,
    id,
    () => dataset.cancelDatasetBackfill(id),
    '已请求取消，等待后台实际终态；已写入的数据不会回滚。',
  )
}

/**
 * 创建台账历史桶回填的启动与取消操作集合。
 * @param table 获取当前台账的函数
 * @param state 回填状态与同步回调
 */
export function useBackfillActions(
  table: () => DatasetTable,
  state: BackfillActionState,
) {
  const ctx: ActionContext = {
    table,
    state,
    auth: useAuthStore(),
    confirm: useConfirm(),
  }
  return { start: () => start(ctx), cancel: () => cancel(ctx) }
}
