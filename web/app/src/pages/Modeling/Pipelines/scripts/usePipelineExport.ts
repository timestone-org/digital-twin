/** @fileoverview 下载已保存的工作流定义。 */
import type { ModelingPipelineSummary } from '@dt/contracts'
import { useToast } from '@dt/ui'
import { onBeforeUnmount, ref } from 'vue'
import * as transfer from '@/api/modelingTransfer'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { downloadJson } from '@/utils/downloadJson'

/** 提供已保存工作流定义的导出下载状态与操作。 */
export function usePipelineExport() {
  const exportingId = ref<string | null>(null)
  const exporting = useRacedFetch()
  const toast = useToast()

  /**
   * 导出并下载指定工作流已保存的定义文件。
   * @param row 目标工作流摘要
   */
  async function exportSaved(row: ModelingPipelineSummary): Promise<void> {
    if (exportingId.value !== null) return
    exportingId.value = row.id
    await exporting.run((signal) => transfer.exportPipeline(row.id, signal), {
      ok: (document) => {
        downloadJson(document, `${row.code}_工作流`)
        toast.success('已导出已保存的工作流定义')
      },
      fail: (caught) => toast.error(describeError(caught)),
      settled: () => {
        exportingId.value = null
      },
    })
  }

  onBeforeUnmount(exporting.cancel)
  return { exportingId, exportSaved }
}
