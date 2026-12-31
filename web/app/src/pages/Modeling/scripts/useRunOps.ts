/** @fileoverview 训练模型的直接发布和训练记录清理。 */
import type { ModelingRunSummary } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'
import { onBeforeUnmount, ref } from 'vue'
import type { Ref } from 'vue'
import { cancelModelingRun } from '@/api/modeling'
import { deleteModelingRun, deployModelingRun } from '@/api/modelingWorkflow'
import { describeError } from '@/composables/useAsyncList'
import { BizError } from '@/api/client'
import { useModelingDeletion } from './useModelingDeletion'

/** 训练记录操作共享的界面状态与生命周期控制。 */
interface ActionState {
  busyId: Ref<string>
  confirm: ReturnType<typeof useConfirm>
  toast: ReturnType<typeof useToast>
  isDisposed: () => boolean
  onDone: () => void
  confirmRemoval: ReturnType<typeof useModelingDeletion>
}
/**
 * 发布训练产出的模型，并在调用格式变更时请求用户二次确认。
 * @param runId 训练记录 ID
 * @param state 共享操作状态
 */
async function deployWithConfirmation(runId: string, state: ActionState) {
  try {
    return await deployModelingRun(runId)
  } catch (caught) {
    if (!(caught instanceof BizError) || caught.code !== 41435) throw caught
    if (state.isDisposed()) return null
    const accepted = await state.confirm.ask({
      title: '新模型的调用格式有变化',
      message:
        '输入字段或输出格式与当前发布模型不同。发布后，原有调用方可能需要调整参数。确认调用方已适配后再继续。',
      confirmText: '已确认格式变化，继续发布',
      danger: true,
    })
    if (!accepted || state.isDisposed()) return null
    return deployModelingRun(runId, true)
  }
}
/**
 * 确认并发布指定训练记录生成的模型。
 * @param runId 训练记录 ID
 * @param state 共享操作状态
 */
async function publish(runId: string, state: ActionState): Promise<void> {
  if (state.busyId.value || state.isDisposed()) return
  const accepted = await state.confirm.ask({
    title: '发布本次训练生成的模型？',
    message:
      '工作流的固定调用入口将切换至本次训练生成的模型。训练记录和历史版本将保留，公式绑定仍指向原版本。若发布校验失败，当前模型将继续提供服务。',
    confirmText: '发布模型',
  })
  if (!accepted || state.isDisposed()) return
  state.busyId.value = runId
  try {
    const deployed = await deployWithConfirmation(runId, state)
    if (deployed === null || state.isDisposed()) return
    state.toast.success(`模型已发布，调用编码：${deployed.code}`)
    state.onDone()
  } catch (caught) {
    if (!state.isDisposed()) state.toast.error(describeError(caught))
  } finally {
    if (!state.isDisposed()) state.busyId.value = ''
  }
}
/**
 * 经删除影响确认后删除指定训练记录。
 * @param row 目标训练记录摘要
 * @param state 共享操作状态
 */
async function remove(
  row: ModelingRunSummary,
  state: ActionState,
): Promise<void> {
  if (state.busyId.value || state.isDisposed()) return
  state.busyId.value = row.id
  try {
    if (!(await state.confirmRemoval(row.id, '删除这次训练记录？'))) return
    state.toast.success('训练记录已删除')
    state.onDone()
  } finally {
    if (!state.isDisposed()) state.busyId.value = ''
  }
}
/**
 * 经二次确认后请求取消指定训练记录的运行。
 * @param row 目标训练记录摘要
 * @param state 共享操作状态
 */
async function cancel(
  row: ModelingRunSummary,
  state: ActionState,
): Promise<void> {
  if (state.busyId.value || state.isDisposed()) return
  const accepted = await state.confirm.ask({
    title: '取消训练',
    message:
      '确定取消该次训练？已提交取消请求后将在当前算子执行完成时停止，本次训练不会产出模型版本。',
    confirmText: '取消训练',
    danger: true,
  })
  if (!accepted || state.isDisposed()) return
  state.busyId.value = row.id
  try {
    await cancelModelingRun(row.id)
    if (state.isDisposed()) return
    state.toast.info('已提交取消请求，当前步骤完成后停止训练。')
    state.onDone()
  } catch (caught) {
    if (!state.isDisposed()) state.toast.error(describeError(caught))
  } finally {
    if (!state.isDisposed()) state.busyId.value = ''
  }
}
/**
 * 提供训练记录发布、取消与删除操作及忙碌状态。
 * @param onDone 操作成功后的刷新回调
 */
export function useRunOps(onDone: () => void) {
  let isDisposed = false
  onBeforeUnmount(() => {
    isDisposed = true
  })
  const state: ActionState = {
    busyId: ref(''),
    confirm: useConfirm(),
    toast: useToast(),
    isDisposed: () => isDisposed,
    onDone,
    confirmRemoval: useModelingDeletion('run', deleteModelingRun),
  }
  return {
    busyId: state.busyId,
    publish: (runId: string) => publish(runId, state),
    cancel: (row: ModelingRunSummary) => cancel(row, state),
    remove: (row: ModelingRunSummary) => remove(row, state),
  }
}
