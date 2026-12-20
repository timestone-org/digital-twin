/** @fileoverview 台账列时间序列的批量读取与历史点位格式转换。 */
import type { DatasetBindingDetail, HistoryPoint } from '@dt/contracts'
import { parseDatasetBindingKey } from '@dt/contracts'
import { DataSourceError } from '@dt/datasources'

import { BizError } from './client'
import { getDatasetSeries, listDatasetTables } from './dataset'
import type { SeriesFetchOutcome } from './pointSeries'
import { resolveWindow } from './pointHistories'

const KEYS_PER_CALL = 50 // 单次序列请求的列数上限
const TABLE_PAGE_SIZE = 200 // 台账目录分页大小
export const TABLE_CACHE_TTL_MS = 60_000 // 台账目录缓存有效期（毫秒）

/** 台账编码映射缓存项。 */
interface TableCacheEntry {
  promise: Promise<ReadonlyMap<string, string>>
  expiresAtMs: number
}

let tableCache: TableCacheEntry | null = null

/** 单条待读取的台账列绑定请求。 */
export interface DatasetSeriesRequest {
  /** 目标槽位键名。 */
  fieldKey: string
  detail: DatasetBindingDetail
}

/** 解析后的单条台账列读取计划。 */
interface Wanted {
  fieldKey: string
  code: string
  columnKey: string
  since: string
  until: string
}

/** 按台账与时间窗归并后的批量读取分组。 */
interface DatasetGroup {
  code: string
  tableId: string
  since: string
  until: string
  /** 列编码到目标槽位键名列表的映射。 */
  slots: Map<string, string[]>
}

/** 台账编码到标识的映射及对应缓存状态。 */
interface TableIds {
  tables: ReadonlyMap<string, string>
  isFresh: boolean
  entry: TableCacheEntry
}

/**
 * 批量读取台账列时间序列并按槽位键返回结果。
 * @param requests 待读取的绑定请求列表
 * @param signal 请求取消信号
 * @param nowMs 当前时间戳（毫秒）
 */
export async function readDatasetSeries(
  requests: readonly DatasetSeriesRequest[],
  signal?: AbortSignal,
  nowMs: number = Date.now(),
): Promise<ReadonlyMap<string, SeriesFetchOutcome>> {
  const found = new Map<string, SeriesFetchOutcome>()
  const wanted = planAll(requests, found, nowMs)
  if (wanted.length === 0) return found
  signal?.throwIfAborted()
  const resolved = await groupByTable(wanted, found, signal, nowMs)
  await Promise.all(
    [...resolved.groups.values()].map(async (group) => {
      const outcomes = await readGroup(group, signal, nowMs, resolved.entry)
      for (const [fieldKey, outcome] of outcomes) {
        found.set(fieldKey, outcome)
      }
    }),
  )
  return found
}

/** 重置台账编码映射缓存。 */
export function __resetDatasetTables(): void {
  tableCache = null
}

/**
 * 逐条解析绑定请求，将无效项直接记为错误结果。
 * @param requests 待读取的绑定请求列表
 * @param found 结果写入映射
 * @param nowMs 当前时间戳（毫秒）
 */
function planAll(
  requests: readonly DatasetSeriesRequest[],
  found: Map<string, SeriesFetchOutcome>,
  nowMs: number,
): Wanted[] {
  const wanted: Wanted[] = []
  for (const request of requests) {
    try {
      wanted.push(planOne(request, nowMs))
    } catch (caught) {
      found.set(request.fieldKey, {
        state: 'error',
        message: failureText(caught),
      })
    }
  }
  return wanted
}

/**
 * 将单条绑定请求解析为台账编码、列编码与时间窗。
 * @param request 单条绑定请求
 * @param nowMs 当前时间戳（毫秒）
 */
function planOne(request: DatasetSeriesRequest, nowMs: number): Wanted {
  const { datasetKey, range } = request.detail
  const parts = parseDatasetBindingKey(datasetKey)
  if (parts === null) {
    throw new DataSourceError(
      'invalid-query',
      `不是台账列身份（应形如 ds:台账编码:列标识）：${datasetKey}`,
    )
  }
  const { fromMs, toMs } = resolveWindow(range, nowMs, request.detail.timezone)
  return {
    fieldKey: request.fieldKey,
    ...parts,
    since: new Date(fromMs).toISOString(),
    until: new Date(toMs).toISOString(),
  }
}

/**
 * 解析目标台账标识并按台账与时间窗归并读取计划。
 * @param wanted 已解析的读取计划列表
 * @param found 结果写入映射
 * @param signal 请求取消信号
 * @param nowMs 当前时间戳（毫秒）
 */
async function groupByTable(
  wanted: readonly Wanted[],
  found: Map<string, SeriesFetchOutcome>,
  signal: AbortSignal | undefined,
  nowMs: number,
): Promise<{
  groups: Map<string, DatasetGroup>
  entry: TableCacheEntry | null
}> {
  const groups = new Map<string, DatasetGroup>()
  let resolved: TableIds
  try {
    resolved = await resolveTables(wanted, signal, nowMs)
  } catch (caught) {
    if (signal?.aborted) throw caught
    const message = failureText(caught)
    for (const one of wanted)
      found.set(one.fieldKey, { state: 'error', message })
    return { groups, entry: null }
  }
  for (const one of wanted) {
    const tableId = resolved.tables.get(one.code)
    if (tableId === undefined) {
      found.set(one.fieldKey, {
        state: 'error',
        message: `未找到编码为 ${one.code} 的台账，无法解析绑定。`,
      })
      continue
    }
    absorb(groups, tableId, one)
  }
  return { groups, entry: resolved.entry }
}

/**
 * 将单条读取计划归并到对应台账与时间窗分组中。
 * @param groups 分组映射
 * @param tableId 目标台账标识
 * @param one 单条读取计划
 */
function absorb(
  groups: Map<string, DatasetGroup>,
  tableId: string,
  one: Wanted,
): void {
  const key = JSON.stringify([tableId, one.since, one.until])
  const group = groups.get(key) ?? {
    code: one.code,
    tableId,
    since: one.since,
    until: one.until,
    slots: new Map<string, string[]>(),
  }
  groups.set(key, group)
  const sharing = group.slots.get(one.columnKey)
  if (sharing === undefined) group.slots.set(one.columnKey, [one.fieldKey])
  else sharing.push(one.fieldKey)
}

/**
 * 获取当前请求所需的台账编码映射，存在缺失编码时刷新一次。
 * @param wanted 已解析的读取计划列表
 * @param signal 请求取消信号
 * @param nowMs 当前时间戳（毫秒）
 */
async function resolveTables(
  wanted: readonly Wanted[],
  signal: AbortSignal | undefined,
  nowMs: number,
): Promise<TableIds> {
  const first = await loadTableIds(signal, nowMs)
  if (first.isFresh) return first
  if (wanted.every((one) => first.tables.has(one.code))) return first
  invalidateTableCache(first.entry)
  try {
    return await loadFreshTableIds(signal, nowMs)
  } catch (caught) {
    if (signal?.aborted) throw caught
    return first
  }
}

/**
 * 清除指定的台账目录缓存项。
 * @param expected 待失效的缓存项，传入 null 时无条件清除
 */
function invalidateTableCache(expected: TableCacheEntry | null): void {
  if (expected === null || tableCache === expected) tableCache = null
}

/**
 * 判断异常是否为请求取消错误。
 * @param caught 捕获的异常对象
 */
function isAbortError(caught: unknown): boolean {
  return caught instanceof DOMException && caught.name === 'AbortError'
}

/**
 * 获取有效期内缓存或重新拉取台账编码映射。
 * @param signal 请求取消信号
 * @param nowMs 当前时间戳（毫秒）
 */
async function loadTableIds(
  signal: AbortSignal | undefined,
  nowMs: number,
): Promise<TableIds> {
  signal?.throwIfAborted()
  const cached = tableCache
  if (cached !== null && nowMs < cached.expiresAtMs) {
    try {
      const tables = await cached.promise
      signal?.throwIfAborted()
      return { tables, isFresh: false, entry: cached }
    } catch (caught) {
      if (!signal?.aborted && isAbortError(caught)) {
        return loadFreshTableIds(signal, nowMs)
      }
      throw caught
    }
  }
  return loadFreshTableIds(signal, nowMs)
}

/**
 * 拉取最新的台账编码映射并更新缓存。
 * @param signal 请求取消信号
 * @param nowMs 当前时间戳（毫秒）
 */
async function loadFreshTableIds(
  signal: AbortSignal | undefined,
  nowMs: number,
): Promise<TableIds> {
  signal?.throwIfAborted()
  const promise = readTableIds(signal)
  const entry: TableCacheEntry = {
    promise,
    expiresAtMs: nowMs + TABLE_CACHE_TTL_MS,
  }
  tableCache = entry
  try {
    const tables = await promise
    signal?.throwIfAborted()
    return { tables, isFresh: true, entry }
  } catch (caught) {
    invalidateTableCache(entry)
    throw caught
  }
}

/**
 * 分页拉取全部台账目录并构建编码到标识的映射。
 * @param signal 请求取消信号
 */
async function readTableIds(
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, string>> {
  const tables = new Map<string, string>()
  let page = 1
  for (;;) {
    signal?.throwIfAborted()
    const result = await listDatasetTables(
      { page, size: TABLE_PAGE_SIZE },
      signal,
    )
    for (const table of result.items) tables.set(table.code, table.id)
    if (result.items.length === 0) {
      if (tables.size < result.total) {
        throw new DataSourceError(
          'invalid-query',
          `台账列表未加载完整（共 ${result.total} 张，已加载 ${tables.size} 张），无法确定绑定的目标台账。`,
        )
      }
      return tables
    }
    const pageSize = result.size > 0 ? result.size : TABLE_PAGE_SIZE
    if (page * pageSize >= result.total) return tables
    page += 1
  }
}

/**
 * 判断异常是否为资源不存在错误。
 * @param caught 捕获的异常对象
 */
function isNotFoundError(caught: unknown): boolean {
  return caught instanceof BizError && caught.status === 404
}

/**
 * 转换序列采样点并忽略时间戳无效的记录。
 * @param points 原始序列采样点列表
 */
function decodeSeriesPoints(
  points: readonly { ts: string; value: unknown }[],
): HistoryPoint[] {
  const valid: HistoryPoint[] = []
  for (const one of points) {
    const timestampMs = Date.parse(one.ts)
    if (Number.isFinite(timestampMs)) {
      valid.push({ t: timestampMs, v: one.value })
    }
  }
  return valid
}

/**
 * 分批读取指定分组内全部列的时间序列。
 * @param tableId 目标台账标识
 * @param group 序列读取分组
 * @param signal 请求取消信号
 */
async function fetchGroupSeries(
  tableId: string,
  group: DatasetGroup,
  signal: AbortSignal | undefined,
): Promise<Map<string, SeriesFetchOutcome>> {
  const keys = [...group.slots.keys()]
  const readings = new Map<string, readonly HistoryPoint[]>()
  let isTruncated = false
  for (let at = 0; at < keys.length; at += KEYS_PER_CALL) {
    const result = await getDatasetSeries(
      tableId,
      keys.slice(at, at + KEYS_PER_CALL),
      { since: group.since, until: group.until },
      signal,
    )
    if (result.is_truncated) isTruncated = true
    for (const [key, points] of Object.entries(result.series)) {
      readings.set(key, decodeSeriesPoints(points))
    }
  }
  return okGroup(group.slots, readings, isTruncated)
}

/**
 * 在目标台账不存在时刷新目录映射并按新标识重试读取。
 * @param group 序列读取分组
 * @param signal 请求取消信号
 * @param nowMs 当前时间戳（毫秒）
 * @param cacheEntry 本次使用的目录缓存项
 * @param originalError 原始失败异常
 */
async function retryGroupAfterNotFound(
  group: DatasetGroup,
  signal: AbortSignal | undefined,
  nowMs: number,
  cacheEntry: TableCacheEntry | null,
  originalError: unknown,
): Promise<Map<string, SeriesFetchOutcome>> {
  invalidateTableCache(cacheEntry)
  let nextTableId: string | undefined
  try {
    nextTableId = (await loadTableIds(signal, nowMs)).tables.get(group.code)
  } catch (reloadError) {
    if (signal?.aborted) throw reloadError
    return failGroup(group.slots, failureText(originalError))
  }
  if (nextTableId === undefined) {
    return failGroup(
      group.slots,
      `未找到编码为 ${group.code} 的台账，无法解析绑定。`,
    )
  }
  if (nextTableId === group.tableId) {
    return failGroup(group.slots, failureText(originalError))
  }
  try {
    return await fetchGroupSeries(nextTableId, group, signal)
  } catch (retryError) {
    if (signal?.aborted) throw retryError
    return failGroup(group.slots, failureText(retryError))
  }
}

/**
 * 读取单个分组的序列数据并收敛异常结果。
 * @param group 序列读取分组
 * @param signal 请求取消信号
 * @param nowMs 当前时间戳（毫秒）
 * @param cacheEntry 本次使用的目录缓存项
 */
async function readGroup(
  group: DatasetGroup,
  signal: AbortSignal | undefined,
  nowMs: number,
  cacheEntry: TableCacheEntry | null,
): Promise<Map<string, SeriesFetchOutcome>> {
  try {
    return await fetchGroupSeries(group.tableId, group, signal)
  } catch (caught) {
    if (signal?.aborted) throw caught
    if (isNotFoundError(caught)) {
      return retryGroupAfterNotFound(group, signal, nowMs, cacheEntry, caught)
    }
    return failGroup(group.slots, failureText(caught))
  }
}

/**
 * 构建读取成功时的槽位结果映射。
 * @param slots 列编码到槽位键名列表的映射
 * @param readings 列编码到采样点列表的映射
 * @param isTruncated 数据是否发生截断
 */
function okGroup(
  slots: ReadonlyMap<string, string[]>,
  readings: ReadonlyMap<string, readonly HistoryPoint[]>,
  isTruncated: boolean,
): Map<string, SeriesFetchOutcome> {
  const found = new Map<string, SeriesFetchOutcome>()
  for (const [columnKey, fieldKeys] of slots) {
    const points = readings.get(columnKey) ?? []
    for (const fieldKey of fieldKeys) {
      found.set(fieldKey, {
        state: 'ok',
        points,
        isTruncated,
        ...(isTruncated ? { truncatedSide: 'early' as const } : {}),
        isStale: false,
      })
    }
  }
  return found
}

/**
 * 构建读取失败时的槽位结果映射。
 * @param slots 列编码到槽位键名列表的映射
 * @param message 错误说明
 */
function failGroup(
  slots: ReadonlyMap<string, string[]>,
  message: string,
): Map<string, SeriesFetchOutcome> {
  const found = new Map<string, SeriesFetchOutcome>()
  for (const fieldKeys of slots.values()) {
    for (const fieldKey of fieldKeys) {
      found.set(fieldKey, { state: 'error', message })
    }
  }
  return found
}

/**
 * 提取异常的展示文本。
 * @param caught 捕获的异常对象
 */
function failureText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}
