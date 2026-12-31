/** @fileoverview 逐条提交批量点位修改并记录完成进度与失败项。 */
import { ref } from 'vue'
import { updatePoint } from '@/api/collect'
import { describeError } from '@/composables/useAsyncList'
import type { PointEditPreview } from './batchPointEdit'

/** 创建批量点位修改提交状态与执行函数。 */
export function useBatchPointEdit() {
  const busy = ref(false)
  const completed = ref(0)
  const failures = ref<(PointEditPreview & { error: string })[]>([])
  /**
   * 逐条提交待修改的点位预览行并记录失败结果。
   * @param rows 待保存的点位修改预览列表
   */
  async function save(rows: readonly PointEditPreview[]): Promise<void> {
    if (busy.value) return
    busy.value = true
    completed.value = 0
    failures.value = []
    try {
      for (const row of rows) {
        try {
          await updatePoint(row.id, row.input)
        } catch (caught) {
          failures.value.push({ ...row, error: describeError(caught) })
        }
        completed.value += 1
      }
    } finally {
      busy.value = false
    }
  }
  return { busy, completed, failures, save }
}
