/** @fileoverview 回看历史前确认是否放弃未保存的画布。 */
import { useConfirm } from '@dt/ui'

/** 已保存或正在回看时直接放行，否则由用户确认放弃草稿。 */
export async function confirmReplay(
  isDirty: boolean,
  isReplaying: boolean,
): Promise<boolean> {
  if (!isDirty || isReplaying) return true
  return useConfirm().ask({
    title: '放弃未保存的画布？',
    message:
      '查看历史运行将替换当前画布，未保存的修改将丢失。如需保留，请先保存再查看。',
    confirmText: '放弃修改并查看',
    cancelText: '保留修改',
    danger: true,
  })
}
