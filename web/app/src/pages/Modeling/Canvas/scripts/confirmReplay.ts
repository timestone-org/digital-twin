/** @fileoverview 回看历史前确认是否放弃未保存的画布。 */
import { useConfirm } from '@dt/ui'

/**
 * 判断是否允许回看历史，未保存且非回看态时请求用户确认。
 * @param isDirty 当前画布是否有未保存修改
 * @param isReplaying 是否已处于历史回看模式
 */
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
