/** @fileoverview 为离线绑定读取当前部署的采集点位和台账列目录。 */
import {
  datasetBindingKey,
  type DatasetTableSummary,
  type Page,
} from '@dt/contracts'

import { listPoints, listSources } from '@/api/collect'
import { listDatasetColumns, listDatasetTables } from '@/api/dataset'

import type {
  OfflineBindingPoint,
  OfflineDatasetColumn,
} from './offlineBindingTypes'

const PAGE_SIZE = 100
const DATASET_CATALOG_CONCURRENCY = 4

/** 翻完管理列表，拒绝有重复或在翻页期间发生数量变化的目录。 */
async function listAll<T extends { id: string }>(
  fetchPage: (page: number) => Promise<Page<T>>,
  signal: AbortSignal,
  name = '采集目录',
): Promise<T[]> {
  const first = await fetchPage(1)
  const items = [...first.items]
  for (let page = 2; items.length < first.total; page += 1) {
    signal.throwIfAborted()
    const result = await fetchPage(page)
    if (result.total !== first.total || result.items.length === 0) {
      throw new Error(`${name}在读取期间发生变化，请重新操作`)
    }
    items.push(...result.items)
  }
  if (new Set(items.map((item) => item.id)).size !== first.total) {
    throw new Error(`${name}在读取期间发生变化，请重新操作`)
  }
  return items
}

/** 只导出台账列的配对字段与类型。 */
async function datasetColumnsOf(
  table: DatasetTableSummary,
  signal: AbortSignal,
): Promise<OfflineDatasetColumn[]> {
  const columns = await listDatasetColumns(table.id, signal)
  return columns.map((column) => ({
    tableCode: table.code,
    tableName: table.name,
    columnKey: column.key,
    name: column.name,
    unit: column.unit,
    dataType: column.data_type,
    source: column.source,
    datasetKey: datasetBindingKey(table.code, column.key),
  }))
}

/**
 * 读取用于离线绑定的台账列定义。
 * @param signal 取消目录读取
 * @param wanted 台账编码集合，省略时读取所有台账，空集合不读取任何列
 */
export async function loadOfflineDatasetCatalog(
  signal: AbortSignal,
  wanted?: ReadonlySet<string>,
): Promise<OfflineDatasetColumn[]> {
  const tables = await listAll(
    (page) => listDatasetTables({ page, size: PAGE_SIZE }, signal),
    signal,
    '台账目录',
  )
  const selected =
    wanted === undefined
      ? tables
      : tables.filter((table) => wanted.has(table.code))
  const columns: OfflineDatasetColumn[] = []
  for (
    let start = 0;
    start < selected.length;
    start += DATASET_CATALOG_CONCURRENCY
  ) {
    signal.throwIfAborted()
    const batch = selected.slice(start, start + DATASET_CATALOG_CONCURRENCY)
    const items = await Promise.all(
      batch.map((table) => datasetColumnsOf(table, signal)),
    )
    for (const table of items) columns.push(...table)
  }
  return columns
}

/** 读取数据源和点位，导出时仅使用配对需要的目录字段。 */
export async function loadOfflineBindingCatalog(
  signal: AbortSignal,
): Promise<OfflineBindingPoint[]> {
  const [sources, points] = await Promise.all([
    listAll((page) => listSources({ page, size: PAGE_SIZE }, signal), signal),
    listAll((page) => listPoints({ page, size: PAGE_SIZE }, signal), signal),
  ])
  const byId = new Map(sources.map((source) => [source.id, source]))
  return points.map((point) => {
    const source = byId.get(point.source_id)
    if (source === undefined) {
      throw new Error('采集目录在读取期间发生变化，请重新操作')
    }
    return {
      sourceCode: source.code,
      sourceName: source.name,
      pointCode: point.code,
      name: point.name,
      description: point.description ?? null,
      unit: point.unit,
      dataType: point.data_type,
      archiveEnabled: point.archive_enabled,
      nodeKey: point.node_key,
    }
  })
}
