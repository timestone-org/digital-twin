/** @fileoverview 离线绑定的模板下载、版本复核与文件预览。 */
import type { DashboardPayload } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'

import { BizError, TransportError } from '@/api/client'
import { getDashboard } from '@/api/dashboard'
import { describeError } from '@/composables/useAsyncList'
import { VERSION_CONFLICT_MESSAGE } from '@/composables/useDashboardDoc'
import { downloadBytes, downloadCsv } from '@/utils/downloadJson'

import { loadOfflineBindingCatalog } from './offlineBindingCatalog'
import {
  listOfflineBindingSlots,
  planOfflineBindings,
} from './offlineBindingPlan'
import type { OfflineBindingPlan } from './offlineBindingTypes'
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

/** 生成下载所需字节，Excel 同时附带服务器点位目录。 */
export async function buildTemplate(
  format: ExportFormat,
  opened: DashboardPayload,
  getManifest: GetModuleManifest,
  signal: AbortSignal,
): Promise<string | Blob> {
  const fresh = await readCurrentDashboard(opened, signal)
  const slots = listOfflineBindingSlots(fresh.nodes, getManifest)
  if (slots.length === 0) throw new Error('此大屏没有可导出的点位绑定槽')
  const input = {
    dashboardId: fresh.id,
    dashboardVersion: fresh.rowVersion,
    slots,
  }
  if (format === 'csv') return exportOfflineBindingCsv(input)
  const points = await loadOfflineBindingCatalog(signal)
  return await exportOfflineBindingWorkbook({ ...input, points })
}

export async function prepareImport(
  input: File,
  opened: DashboardPayload,
  getManifest: GetModuleManifest,
  signal: AbortSignal,
): Promise<PendingImport> {
  const rows = await readOfflineBindingFile(input)
  signal.throwIfAborted()
  const fresh = await readCurrentDashboard(opened, signal)
  const slots = listOfflineBindingSlots(fresh.nodes, getManifest)
  const points =
    rows.length === 0 ? [] : await loadOfflineBindingCatalog(signal)
  return {
    fileName: input.name,
    dashboardId: fresh.id,
    rowVersion: fresh.rowVersion,
    plan: planOfflineBindings(fresh, slots, points, rows),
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
