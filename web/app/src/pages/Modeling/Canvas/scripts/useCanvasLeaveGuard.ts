/** @fileoverview 建模画布的站内离开与关页保护。 */
import { useConfirm } from '@dt/ui'
import { useWorkspaceGuard } from '@/features/workspace/useWorkspaceGuard'

import { useUnsavedGuard } from '@/composables/useUnsavedGuard'

/** 未保存的图只在内存中；取消离开时保留当前画布和撤销栈。 */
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
