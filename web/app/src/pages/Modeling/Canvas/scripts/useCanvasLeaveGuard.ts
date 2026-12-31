/** @fileoverview 建模画布的站内离开与关页保护。 */
import { useConfirm } from '@dt/ui'
import { useWorkspaceGuard } from '@/features/workspace/useWorkspaceGuard'

import { useUnsavedGuard } from '@/composables/useUnsavedGuard'

/**
 * 注册画布未保存变更的站内切换与关闭页面保护。
 * @param isDirty 判断画布是否存在未保存修改的函数
 */
export function useCanvasLeaveGuard(isDirty: () => boolean): void {
  const confirm = useConfirm()
  useUnsavedGuard(isDirty)
  useWorkspaceGuard(
    () =>
      !isDirty() ||
      confirm.ask({
        title: '放弃未保存的画布？',
        message:
          '工作流存在未保存的修改，离开后将丢失。如需保留，请取消并保存。',
        confirmText: '放弃修改并离开',
        cancelText: '保留修改',
        danger: true,
      }),
    (to, from) => to.params['pipelineId'] !== from.params['pipelineId'],
  )
}
