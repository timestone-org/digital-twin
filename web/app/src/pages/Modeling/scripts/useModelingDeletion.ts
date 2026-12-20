/** @fileoverview 单项建模删除的预览、确认及卸载清理。 */
import type { ModelingDeletionImpact } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'
import { onBeforeUnmount } from 'vue'
import {
  getModelingDeletionImpact,
  type ModelingDeletionKind,
} from '@/api/modelingWorkflow'
import { describeError } from '@/composables/useAsyncList'
import {
  deletionBlock,
  deletionPrompt,
  type ConfirmModelingRemoval,
} from './modelingDeletion'

/**
 * 创建单项建模删除控制器，在执行前预览影响并弹出确认。
 * @param kind 删除资源类型
 * @param remove 单项删除执行函数
 */
export function useModelingDeletion(
  kind: ModelingDeletionKind,
  remove: ConfirmModelingRemoval,
) {
  const confirm = useConfirm()
  const toast = useToast()
  let isDisposed = false
  let preview: AbortController | null = null
  let confirmationId: number | null = null

  onBeforeUnmount(() => {
    isDisposed = true
    preview?.abort()
    if (confirmationId !== null && confirm.pending.value?.id === confirmationId)
      confirm.resolve(false)
  })

  /**
   * 校验删除阻断条件并向用户弹出删除确认弹窗。
   * @param title 确认弹窗标题
   * @param impact 服务端返回的删除影响预览
   */
  async function ask(
    title: string,
    impact: ModelingDeletionImpact,
  ): Promise<boolean> {
    const block = deletionBlock(impact)
    if (block) throw new Error(block)
    const answer = confirm.ask(deletionPrompt(kind, title, impact))
    confirmationId = confirm.pending.value?.id ?? null
    try {
      return await answer
    } finally {
      confirmationId = null
    }
  }

  return async (id: string, title: string): Promise<boolean> => {
    if (isDisposed || preview !== null) return false
    preview = new AbortController()
    try {
      const impact = await getModelingDeletionImpact(kind, id, preview.signal)
      if (isDisposed) return false
      if (!(await ask(title, impact)) || isDisposed) return false
      await remove(id, impact.confirmation_token)
      return !isDisposed
    } catch (caught) {
      if (!isDisposed) toast.error(describeError(caught))
      return false
    } finally {
      preview = null
    }
  }
}
