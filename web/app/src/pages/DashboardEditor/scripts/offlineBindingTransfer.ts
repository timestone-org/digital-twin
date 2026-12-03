/** @fileoverview 离线绑定的模板下载、版本复核与文件预览。 */
import type { DashboardPayload } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'

import { BizError, TransportError } from '@/api/client'
import { getDashboard } from '@/api/dashboard'
import { describeError } from '@/composables/useAsyncList'
import { VERSION_CONFLICT_MESSAGE } from '@/composables/useDashboardDoc'
import { downloadBytes, downloadCsv } from '@/utils/downloadJson'

import {
  loadOfflineBindingCatalog,
  loadOfflineDatasetCatalog,
} from './offlineBindingCatalog'
import {
  hasDatasetTarget,
  hasPointTarget,
  listOfflineBindingSlots,
  planOfflineBindings,
} from './offlineBindingPlan'
import type {
  OfflineBindingAccess,
  OfflineBindingPlan,
  OfflineBindingRow,
} from './offlineBindingTypes'
import {
  exportOfflineBindingCsv,
  exportOfflineBindingWorkbook,
  readOfflineBindingFile,
} from './offlineBindingWorkbook'

export interface PendingImport {
  fileName: string
  dashboardId: string
  rowVersion: number
  plan: OfflineBindingPlan
}

export type ExportFormat = 'xlsx' | 'csv'

interface OfflineTransferOptions {
  getManifest: GetModuleManifest
  access: () => OfflineBindingAccess
}

/** 明确提示文件错误，同时沿用服务端字段级错误的显示。 */
export function operationError(caught: unknown): string {
  if (caught instanceof BizError || caught instanceof TransportError) {
    return describeError(caught)
  }
  return caught instanceof Error ? caught.message : '操作失败，请重试'
}

/** 校验编辑器中的保存版本仍是服务器的当前版本。 */
async function readCurrentDashboard(
  opened: DashboardPayload,
  signal: AbortSignal,
): Promise<DashboardPayload> {
  const fresh = await getDashboard(opened.id, signal)
  if (fresh.rowVersion !== opened.rowVersion) {
    throw new Error(VERSION_CONFLICT_MESSAGE)
  }
  return fresh
}

/** 生成下载所需字节，Excel 同时附带当前账号可读取的目录。 */
export async function buildTemplate(
  format: ExportFormat,
  opened: DashboardPayload,
  options: OfflineTransferOptions,
  signal: AbortSignal,
): Promise<string | Blob> {
  const fresh = await readCurrentDashboard(opened, signal)
  const slots = listOfflineBindingSlots(fresh.nodes, options.getManifest)
  if (slots.length === 0) throw new Error('此大屏没有可导出的绑定槽')
  const input = {
    dashboardId: fresh.id,
    dashboardVersion: fresh.rowVersion,
    slots,
  }
  if (format === 'csv') return exportOfflineBindingCsv(input)
  const access = options.access()
  const [points, datasetColumns] = await Promise.all([
    access.collect ? loadOfflineBindingCatalog(signal) : undefined,
    access.dataset ? loadOfflineDatasetCatalog(signal) : undefined,
  ])
  return await exportOfflineBindingWorkbook({
    ...input,
    ...(points === undefined ? {} : { points }),
    ...(datasetColumns === undefined ? {} : { datasetColumns }),
  })
}

/** 预览只请求回填中用到的目录，双来源在同一批验证。 */
function loadPreviewCatalogs(
  rows: readonly OfflineBindingRow[],
  access: OfflineBindingAccess,
  signal: AbortSignal,
) {
  const needsPoints = rows.some(hasPointTarget)
  const needsDataset = rows.some(hasDatasetTarget)
  if (needsPoints && !access.collect)
    throw new Error('缺少数据采集查看权限，无法校验目标点位')
  if (needsDataset && !access.dataset)
    throw new Error('缺少台账查看权限，无法校验目标台账列')
  const wanted = new Set(
    rows.flatMap((row) =>
      row.targetDatasetCode ? [row.targetDatasetCode] : [],
    ),
  )
  return Promise.all([
    needsPoints ? loadOfflineBindingCatalog(signal) : [],
    wanted.size > 0 ? loadOfflineDatasetCatalog(signal, wanted) : [],
  ])
}

export async function prepareImport(
  input: File,
  opened: DashboardPayload,
  options: OfflineTransferOptions,
  signal: AbortSignal,
): Promise<PendingImport> {
  const rows = await readOfflineBindingFile(input)
  signal.throwIfAborted()
  const fresh = await readCurrentDashboard(opened, signal)
  const slots = listOfflineBindingSlots(fresh.nodes, options.getManifest)
  const [points, datasetColumns] = await loadPreviewCatalogs(
    rows,
    options.access(),
    signal,
  )
  return {
    fileName: input.name,
    dashboardId: fresh.id,
    rowVersion: fresh.rowVersion,
    plan: planOfflineBindings(fresh, slots, points, rows, datasetColumns),
  }
}

export function isReadyToApply(
  prepared: PendingImport | null,
  dashboard: DashboardPayload | null,
): boolean {
  return (
    prepared !== null &&
    prepared.plan.errorCount === 0 &&
    prepared.plan.changeCount > 0 &&
    dashboard?.id === prepared.dashboardId &&
    dashboard.rowVersion === prepared.rowVersion
  )
}

export function downloadTemplate(
  book: string | Blob,
  opened: DashboardPayload,
): void {
  const name = `${opened.name}-点位绑定模板`
  if (typeof book === 'string') downloadCsv(book, name)
  else downloadBytes(book, `${name}.xlsx`)
}
