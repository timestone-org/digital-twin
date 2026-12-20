/**
 * @fileoverview 当前大屏导出为 JSON 文件的操作入口。
 */
import type { DashboardPayload } from '@dt/contracts'

import { exportDashboard } from '@/api/dashboardTransfer'
import { fromExportPackage } from '@/api/dashboardTransferWire'
import { downloadJson } from '@/utils/downloadJson'

/**
 * 导出当前大屏配置为可再次导入的 JSON 文件，失败时回调提示信息。
 * @param current 当前大屏载荷
 * @param includePointBindings 是否包含点位绑定
 * @param onFailure 导出失败时的错误提示回调
 */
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
