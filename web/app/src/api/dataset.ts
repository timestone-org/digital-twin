/** @fileoverview 数据台账的台账定义、列定义、数据行、人工修正、重算、回填与序列接口封装。 */

import type {
  CursorPage,
  DatasetAggFunc,
  DatasetBackfillJob,
  DatasetCollectMode,
  DatasetColumn,
  DatasetColumnSource,
  DatasetColumnType,
  DatasetFormulaCatalog,
  DatasetFormulaPreview,
  DatasetFormulaValidation,
  DatasetOverrideBulkClear,
  DatasetOverrideWrite,
  DatasetRecomputeJob,
  DatasetRecord,
  DatasetRecordDelete,
  DatasetRecordWrite,
  DatasetSeries,
  DatasetTable,
  DatasetTableSummary,
  Page,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'

import { request, requestData, type RequestOptions } from './client'
import { newIdempotencyKey } from './idempotency'

/**
 * 为请求选项补全平台服务地址。
 * @param options 原始请求选项
 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/**
 * 生成写操作的幂等请求头。
 * @param key 幂等键
 */
function idempotent(key: string): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/** 历史桶回填的时间范围参数。 */
export interface DatasetBackfillInput {
  since: string
  until: string
}

/**
 * 发起台账历史桶回填任务。
 * @param tableId 台账标识
 * @param input 回填时间范围
 * @param key 幂等键
 */
export function startDatasetBackfill(
  tableId: string,
  input: DatasetBackfillInput,
  key = newIdempotencyKey(),
): Promise<DatasetBackfillJob> {
  return requestData(
    `/dataset-tables/${tableId}/backfill`,
    onPlatform({
      method: 'POST',
      body: input,
      headers: idempotent(key),
    }),
  )
}

/**
 * 查询台账当前保留的历史回填任务，无任务时返回 null。
 * @param tableId 台账标识
 * @param signal 请求取消信号
 */
export function getDatasetBackfill(
  tableId: string,
  signal?: AbortSignal,
): Promise<DatasetBackfillJob | null> {
  return request(`/dataset-tables/${tableId}/backfill`, onPlatform({ signal }))
}

/**
 * 取消台账正在执行的历史回填任务。
 * @param tableId 台账标识
 * @param key 幂等键
 */
export function cancelDatasetBackfill(
  tableId: string,
  key = newIdempotencyKey(),
): Promise<DatasetBackfillJob> {
  return requestData(
    `/dataset-tables/${tableId}/backfill`,
    onPlatform({
      method: 'DELETE',
      headers: idempotent(key),
    }),
  )
}

/** 台账列表分页查询参数。 */
export type DatasetTableQuery = {
  page?: number | undefined
  size?: number | undefined
  q?: string | undefined
}

/** 新建台账的请求参数。 */
export interface DatasetTableCreateInput {
  /** 台账唯一编码，创建后不可修改。 */
  code: string
  name: string
  description?: string | null | undefined
  collect_mode?: DatasetCollectMode | undefined
  /** 单行覆盖的聚合桶宽（毫秒）。 */
  collect_interval_ms?: number | undefined
  /** 数据保留天数，null 表示永久保留。 */
  retention_days?: number | null | undefined
  is_enabled?: boolean | undefined
}

/** 更新台账的请求参数，缺省字段保持不变。 */
export interface DatasetTablePatchInput {
  name?: string | undefined
  description?: string | null | undefined
  collect_mode?: DatasetCollectMode | undefined
  collect_interval_ms?: number | undefined
  retention_days?: number | null | undefined
  is_enabled?: boolean | undefined
}

/**
 * 分页查询台账摘要列表。
 * @param query 分页与搜索参数
 * @param signal 请求取消信号
 */
export async function listDatasetTables(
  query: DatasetTableQuery = {},
  signal?: AbortSignal,
): Promise<Page<DatasetTableSummary>> {
  return await requestData<Page<DatasetTableSummary>>(
    '/dataset-tables',
    onPlatform({ query, signal }),
  )
}

/**
 * 新建一张台账。
 * @param input 台账定义参数
 * @param key 幂等键
 */
export async function createDatasetTable(
  input: DatasetTableCreateInput,
  key: string = newIdempotencyKey(),
): Promise<DatasetTable> {
  return await requestData<DatasetTable>(
    '/dataset-tables',
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

/**
 * 更新指定台账配置。
 * @param tableId 台账标识
 * @param patch 需要更新的字段
 * @param key 幂等键
 */
export async function updateDatasetTable(
  tableId: string,
  patch: DatasetTablePatchInput,
  key: string = newIdempotencyKey(),
): Promise<DatasetTable> {
  return await requestData<DatasetTable>(
    `/dataset-tables/${tableId}`,
    onPlatform({ method: 'PATCH', body: patch, headers: idempotent(key) }),
  )
}

/**
 * 删除指定台账，支持在存在关联影响时强制删除。
 * @param tableId 台账标识
 * @param isForced 是否强制删除
 * @param key 幂等键
 */
export async function deleteDatasetTable(
  tableId: string,
  isForced = false,
  key: string = newIdempotencyKey(),
): Promise<void> {
  await request<null>(
    `/dataset-tables/${tableId}`,
    onPlatform({
      method: 'DELETE',
      query: { force: isForced },
      headers: idempotent(key),
    }),
  )
}

/**
 * 获取指定台账的完整详情与列定义。
 * @param tableId 台账标识
 */
export async function getDatasetTable(tableId: string): Promise<DatasetTable> {
  return await requestData<DatasetTable>(
    `/dataset-tables/${tableId}`,
    onPlatform(),
  )
}

/** 新增台账列的请求参数。 */
export interface DatasetColumnCreateInput {
  key: string
  name: string
  unit?: string | null | undefined
  /** 展示小数位，null 表示不限。 */
  decimals?: number | null | undefined
  data_type?: DatasetColumnType | undefined
  source?: DatasetColumnSource | undefined
  /** 点位汇总列的聚合函数。 */
  agg?: DatasetAggFunc | undefined
  /** 绑定点位身份。 */
  node_key?: string | null | undefined
  formula?: string | null | undefined
  is_required?: boolean | undefined
  default_value?: unknown
  /** 列排序位置，缺省排在末尾。 */
  order_index?: number | null | undefined
}

/** 更新台账列的请求参数，缺省字段保持不变。 */
export interface DatasetColumnPatchInput {
  name?: string | undefined
  unit?: string | null | undefined
  decimals?: number | null | undefined
  data_type?: DatasetColumnType | undefined
  source?: DatasetColumnSource | undefined
  agg?: DatasetAggFunc | undefined
  node_key?: string | null | undefined
  formula?: string | null | undefined
  is_required?: boolean | undefined
  default_value?: unknown
  order_index?: number | undefined
}

/**
 * 获取指定台账的全部列定义。
 * @param tableId 台账标识
 * @param signal 请求取消信号
 */
export async function listDatasetColumns(
  tableId: string,
  signal?: AbortSignal,
): Promise<DatasetColumn[]> {
  return await requestData<DatasetColumn[]>(
    `/dataset-tables/${tableId}/columns`,
    onPlatform({ signal }),
  )
}

/**
 * 为指定台账新增一列。
 * @param tableId 台账标识
 * @param input 列定义参数
 * @param key 幂等键
 */
export async function createDatasetColumn(
  tableId: string,
  input: DatasetColumnCreateInput,
  key: string = newIdempotencyKey(),
): Promise<DatasetColumn> {
  return await requestData<DatasetColumn>(
    `/dataset-tables/${tableId}/columns`,
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

/**
 * 更新指定台账列。
 * @param tableId 台账标识
 * @param columnId 列标识
 * @param patch 需要更新的字段
 * @param key 幂等键
 */
export async function updateDatasetColumn(
  tableId: string,
  columnId: string,
  patch: DatasetColumnPatchInput,
  key: string = newIdempotencyKey(),
): Promise<DatasetColumn> {
  return await requestData<DatasetColumn>(
    `/dataset-tables/${tableId}/columns/${columnId}`,
    onPlatform({ method: 'PATCH', body: patch, headers: idempotent(key) }),
  )
}

/**
 * 删除指定台账列，支持在被引用时强制删除。
 * @param tableId 台账标识
 * @param columnId 列标识
 * @param isForced 是否跳过引用校验强制删除
 * @param key 幂等键
 */
export async function deleteDatasetColumn(
  tableId: string,
  columnId: string,
  isForced = false,
  key: string = newIdempotencyKey(),
): Promise<void> {
  await request<null>(
    `/dataset-tables/${tableId}/columns/${columnId}`,
    onPlatform({
      method: 'DELETE',
      query: { force: isForced },
      headers: idempotent(key),
    }),
  )
}

/**
 * 按给定顺序重排指定台账的列。
 * @param tableId 台账标识
 * @param columnIds 目标顺序的列标识列表
 * @param key 幂等键
 */
export async function reorderDatasetColumns(
  tableId: string,
  columnIds: readonly string[],
  key: string = newIdempotencyKey(),
): Promise<DatasetColumn[]> {
  return await requestData<DatasetColumn[]>(
    `/dataset-tables/${tableId}/columns:reorder`,
    onPlatform({
      method: 'POST',
      body: { column_ids: columnIds },
      headers: idempotent(key),
    }),
  )
}

/**
 * 获取指定台账的公式函数目录及可引用字段信息。
 * @param tableId 台账标识
 * @param signal 请求取消信号
 */
export async function getDatasetFormulaCatalog(
  tableId: string,
  signal?: AbortSignal,
): Promise<DatasetFormulaCatalog> {
  return await requestData<DatasetFormulaCatalog>(
    `/dataset-tables/${tableId}/formula-functions`,
    onPlatform({ signal }),
  )
}

/** 公式校验与试算共用的草稿参数。 */
export interface DatasetFormulaDraft {
  formula: string
  /** 正在编辑的目标列编码。 */
  column_key?: string | undefined
}

/**
 * 校验一条台账公式草稿。
 * @param tableId 台账标识
 * @param draft 公式草稿
 * @param signal 请求取消信号
 */
export async function validateDatasetFormula(
  tableId: string,
  draft: DatasetFormulaDraft,
  signal?: AbortSignal,
): Promise<DatasetFormulaValidation> {
  return await requestData<DatasetFormulaValidation>(
    `/dataset-tables/${tableId}/formula:validate`,
    onPlatform({ method: 'POST', body: draft, signal }),
  )
}

/**
 * 使用样例值试算一条台账公式草稿。
 * @param tableId 台账标识
 * @param draft 公式草稿与样例取值
 * @param signal 请求取消信号
 */
export async function previewDatasetFormula(
  tableId: string,
  draft: DatasetFormulaDraft & { values: Record<string, unknown> },
  signal?: AbortSignal,
): Promise<DatasetFormulaPreview> {
  return await requestData<DatasetFormulaPreview>(
    `/dataset-tables/${tableId}/formula:preview`,
    onPlatform({ method: 'POST', body: draft, signal }),
  )
}

/** 数据行游标分页查询参数。 */
export type DatasetRecordQuery = {
  /** 单页返回条数上限。 */
  limit?: number | undefined
  /** 上一页返回的不透明游标。 */
  after?: string | undefined
  /** 数据时间下界。 */
  since?: string | undefined
  until?: string | undefined
}

/**
 * 按游标分页查询台账数据行。
 * @param tableId 台账标识
 * @param query 分页与时间范围参数
 * @param signal 请求取消信号
 */
export async function listDatasetRecords(
  tableId: string,
  query: DatasetRecordQuery = {},
  signal?: AbortSignal,
): Promise<CursorPage<DatasetRecord>> {
  return await requestData<CursorPage<DatasetRecord>>(
    `/dataset-tables/${tableId}/records`,
    onPlatform({ query, signal }),
  )
}

/** 录入或更新单条数据行的请求参数。 */
export interface DatasetRecordInput {
  /** 数据时间，建行缺省取当前时刻。 */
  ts?: string | undefined
  values: Record<string, unknown>
}

/**
 * 录入一条台账数据行。
 * @param tableId 台账标识
 * @param input 数据时间与列取值
 * @param key 幂等键
 */
export async function createDatasetRecord(
  tableId: string,
  input: DatasetRecordInput,
  key: string = newIdempotencyKey(),
): Promise<DatasetRecordWrite> {
  return await requestData<DatasetRecordWrite>(
    `/dataset-tables/${tableId}/records`,
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

/** 台账单条数据行的定位信息。 */
export interface DatasetRowRef {
  tableId: string
  rowId: string
  ts: string
  locatorTs?: string
}

/**
 * 构造数据行的时间定位查询参数。
 * @param row 行定位信息
 */
function recordTimeQuery(row: DatasetRowRef): Record<string, string> {
  return row.locatorTs === undefined
    ? { ts: row.ts }
    : { locator_ts: row.locatorTs }
}

/**
 * 更新指定台账数据行的取值或数据时间。
 * @param row 行定位信息
 * @param input 新的数据时间与列取值
 * @param key 幂等键
 */
export async function updateDatasetRecord(
  row: DatasetRowRef,
  input: DatasetRecordInput,
  key: string = newIdempotencyKey(),
): Promise<DatasetRecordWrite> {
  return await requestData<DatasetRecordWrite>(
    `/dataset-tables/${row.tableId}/records/${row.rowId}`,
    onPlatform({
      method: 'PATCH',
      query: recordTimeQuery(row),
      body: input,
      headers: idempotent(key),
    }),
  )
}

/**
 * 删除指定台账数据行。
 * @param row 行定位信息
 * @param key 幂等键
 */
export async function deleteDatasetRecord(
  row: DatasetRowRef,
  key: string = newIdempotencyKey(),
): Promise<DatasetRecordDelete> {
  return await requestData<DatasetRecordDelete>(
    `/dataset-tables/${row.tableId}/records/${row.rowId}`,
    onPlatform({
      method: 'DELETE',
      query: recordTimeQuery(row),
      headers: idempotent(key),
    }),
  )
}

/**
 * 撤销指定数据行中若干列的人工修正。
 * @param row 行定位信息
 * @param keys 待撤销的列编码列表，缺省撤销整行
 * @param key 幂等键
 */
export async function clearDatasetRecordOverrides(
  row: DatasetRowRef,
  keys: readonly string[] | null = null,
  key: string = newIdempotencyKey(),
): Promise<DatasetOverrideWrite> {
  return await requestData<DatasetOverrideWrite>(
    `/dataset-tables/${row.tableId}/records/${row.rowId}/overrides`,
    onPlatform({
      method: 'DELETE',
      query: recordTimeQuery(row),
      body: { keys },
      headers: idempotent(key),
    }),
  )
}

/** 按列与时间范围批量撤销人工修正的参数。 */
export interface DatasetOverrideBulkInput {
  column_keys: readonly string[]
  since?: string | undefined
  until?: string | undefined
}

/**
 * 按列和时间范围批量撤销人工修正。
 * @param tableId 台账标识
 * @param input 列编码与时间范围
 * @param key 幂等键
 */
export async function clearDatasetOverridesInRange(
  tableId: string,
  input: DatasetOverrideBulkInput,
  key: string = newIdempotencyKey(),
): Promise<DatasetOverrideBulkClear> {
  return await requestData<DatasetOverrideBulkClear>(
    `/dataset-tables/${tableId}/overrides:clear`,
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

/** 时间范围参数，两端留空表示不限范围。 */
export interface DatasetRangeInput {
  since?: string | undefined
  until?: string | undefined
}

/**
 * 发起台账公式列重算任务。
 * @param tableId 台账标识
 * @param range 重算时间范围
 * @param key 幂等键
 */
export async function startDatasetRecompute(
  tableId: string,
  range: DatasetRangeInput = {},
  key: string = newIdempotencyKey(),
): Promise<DatasetRecomputeJob> {
  return await requestData<DatasetRecomputeJob>(
    `/dataset-tables/${tableId}:recompute`,
    onPlatform({ method: 'POST', body: range, headers: idempotent(key) }),
  )
}

/**
 * 查询台账当前保留的公式重算任务进度，无任务时返回 null。
 * @param tableId 台账标识
 * @param signal 请求取消信号
 */
export function getDatasetRecompute(
  tableId: string,
  signal?: AbortSignal,
): Promise<DatasetRecomputeJob | null> {
  return request(`/dataset-tables/${tableId}/recompute`, onPlatform({ signal }))
}

/**
 * 查询台账若干列在指定时间范围内的时间序列数据。
 * @param tableId 台账标识
 * @param keys 列编码列表
 * @param range 查询时间范围
 * @param signal 请求取消信号
 */
export async function getDatasetSeries(
  tableId: string,
  keys: readonly string[],
  range: DatasetRangeInput = {},
  signal?: AbortSignal,
): Promise<DatasetSeries> {
  const params = new URLSearchParams()
  for (const key of keys) params.append('keys', key)
  if (range.since !== undefined) params.set('since', range.since)
  if (range.until !== undefined) params.set('until', range.until)
  return await requestData<DatasetSeries>(
    `/dataset-tables/${tableId}/series?${params.toString()}`,
    onPlatform({ signal }),
  )
}
