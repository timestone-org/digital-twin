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

/** 待应用的离线绑定导入预览结果。 */
export interface PendingImport {
  fileName: string
  dashboardId: string
  rowVersion: number
  plan: OfflineBindingPlan
}

/** 离线绑定模板支持的导出格式。 */
export type ExportFormat = 'xlsx' | 'csv'

/** 离线绑定模板导出与导入预览所需的依赖配置。 */
interface OfflineTransferOptions {
  getManifest: GetModuleManifest
  access: () => OfflineBindingAccess
}

/**
 * 将导入或导出过程中的异常转换为用户可读的错误提示。
 * @param caught 捕获的异常对象
 */
export function operationError(caught: unknown): string {
  if (caught instanceof BizError || caught instanceof TransportError) {
    return describeError(caught)
  }
  return caught instanceof Error ? caught.message : '操作失败，请重试'
}

/**
 * 获取最新大屏数据并校验其版本与编辑器中打开的版本一致。
 * @param opened 编辑器当前打开的大屏
 * @param signal 取消信号
 */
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

/**
 * 生成可下载的离线绑定模板内容，工作簿格式同时附带可访问的目录数据。
 * @param format 导出文件格式
 * @param opened 编辑器当前打开的大屏
 * @param options 清单与权限配置
 * @param signal 取消信号
 */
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

/**
 * 按导入行实际引用的来源类型读取校验所需的目录数据。
 * @param rows 导入的离线绑定行
 * @param access 当前账号的目录访问权限
 * @param signal 取消信号
 */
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

/**
 * 解析上传的绑定表文件并基于最新大屏与目录生成导入预览计划。
 * @param input 用户上传的绑定表文件
 * @param opened 编辑器当前打开的大屏
 * @param options 清单与权限配置
 * @param signal 取消信号
 */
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

/**
 * 判断导入预览结果是否无错误、存在变更且与当前大屏版本匹配。
 * @param prepared 待应用的导入预览结果
 * @param dashboard 编辑器当前大屏
 */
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

/**
 * 触发离线绑定模板文件下载。
 * @param book 生成的 CSV 文本或工作簿二进制对象
 * @param opened 编辑器当前打开的大屏
 */
export function downloadTemplate(
  book: string | Blob,
  opened: DashboardPayload,
): void {
  const name = `${opened.name}-点位绑定模板`
  if (typeof book === 'string') downloadCsv(book, name)
  else downloadBytes(book, `${name}.xlsx`)
}
