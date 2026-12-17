/** @fileoverview 工作流确认删除及列表刷新。 */
import type { ModelingPipelineSummary } from '@dt/contracts'
import { useToast } from '@dt/ui'
import type { Ref } from 'vue'
import { deleteModelingPipeline } from '@/api/modeling'
import { useWorkspace } from '@/features/workspace/context'
import { useModelingDeletion } from '../../scripts/useModelingDeletion'

export function usePipelineRemoval(isSaving: Ref<boolean>, onDone: () => void) {
  const toast = useToast()
  const workspace = useWorkspace()
  const remove = useModelingDeletion('pipeline', deleteModelingPipeline)
  return async (row: ModelingPipelineSummary): Promise<void> => {
    if (isSaving.value) return
    isSaving.value = true
    try {
      if (await remove(row.id, `删除「${row.name}」？`)) {
        workspace?.evict((tab) => tab.route.params['pipelineId'] === row.id)
        toast.success('工作流已删除')
        onDone()
      }
    } finally {
      isSaving.value = false
    }
  }
}
