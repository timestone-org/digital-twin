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

const PAGE_SIZE = 100 // 目录分页大小
const DATASET_CATALOG_CONCURRENCY = 4 // 台账列读取并发数

/**
 * 分页拉取完整目录列表，并在数量变化或出现重复时抛出异常。
 * @param fetchPage 单页读取函数
 * @param signal 取消信号
 * @param name 用于错误提示的目录名称
 */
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

/**
 * 读取单个台账表的列定义并映射为离线绑定目录项。
 * @param table 台账表摘要
 * @param signal 取消信号
 */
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
 * 读取用于离线绑定的台账列定义目录。
 * @param signal 取消信号
 * @param wanted 需要读取的台账编码集合，省略时读取全部台账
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

/**
 * 读取当前部署的数据源与点位离线绑定目录。
 * @param signal 取消信号
 */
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
