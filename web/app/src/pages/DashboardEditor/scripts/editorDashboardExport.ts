/** @fileoverview 导出当前大屏的 JSON 文件。 */
import type { DashboardPayload } from '@dt/contracts'

import { exportDashboard } from '@/api/dashboardTransfer'
import { fromExportPackage } from '@/api/dashboardTransferWire'
import { downloadJson } from '@/utils/downloadJson'

/** 导入只认 snake_case，落盘须经过 fromExportPackage。 */
export async function exportDashboardFile(
  current: DashboardPayload,
  includePointBindings: boolean,
  onFailure: (message: string) => void,
): Promise<void> {
  try {
    const packed = fromExportPackage(
      await exportDashboard(current.id, { includePointBindings }),
    )
    downloadJson(packed, current.name)
  } catch {
    onFailure('导出失败，请稍后再试')
  }
}
