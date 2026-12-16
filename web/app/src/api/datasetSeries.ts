/**
 * @fileoverview 台账列序列的批量取数：把若干条 `dataset` 取数说明折成尽可能少的
 * `GET /dataset-tables/{id}/series`，并把台账那套线形转成历史读侧的 `HistoryPoint`。
 *
 * ⚠ 两套线形不是一回事：台账回的是 `{ts: RFC3339 串, value}`，历史读侧要的是
 * `{t: UTC 毫秒, v}`。逐点转换这一步漏了或混入 NaN，时间轴会塌掉而不报任何错。
 * ⚠ `HistoryTimeRange.limit` 在这一支**无处可放**：`:series` 端点只收 since /
 * until，没有 limit 参数（一次最多回 `MAX_SERIES_ROWS` = 20000 行、留的是最新
 * 那批）。故这里显式丢弃它，而不是拼进去假装它生效。
 */
import type { DatasetBindingDetail, HistoryPoint } from '@dt/contracts'
import { parseDatasetBindingKey } from '@dt/contracts'
import { DataSourceError } from '@dt/datasources'

import { BizError } from './client'
import { getDatasetSeries, listDatasetTables } from './dataset'
import type { SeriesFetchOutcome } from './pointSeries'
import { resolveWindow } from './pointHistories'

/** 一次问多少列，与后端 `MAX_SERIES_KEYS` 同值。 */
const KEYS_PER_CALL = 50

/** 台账列表单页条数上限（后端 `size` 上限 200）。 */
const TABLE_PAGE_SIZE = 200

/** 台账编码目录缓存有效期（毫秒）。 */
export const TABLE_CACHE_TTL_MS = 60_000

interface TableCacheEntry {
  promise: Promise<ReadonlyMap<string, string>>
  expiresAtMs: number
}

/**
 * 台账编码 → 台账 id 的短时缓存。
 * ⚠ 失败不缓存，避免一次网络抖动让这一屏永久解不出表；删表重建改 ID 后查序列
 * 遇 404 时由 `readGroup` 主动失效并重查一次。
 */
let tableCache: TableCacheEntry | null = null

/** 一条待取的台账列绑定。 */
export interface DatasetSeriesRequest {
  /** 槽键，回填时按它对号入座。 */
  fieldKey: string
  detail: DatasetBindingDetail
}

/** 一条绑定拆开之后要的那几样。 */
interface Wanted {
  fieldKey: string
  code: string
  columnKey: string
  since: string
  until: string
}

/** 一组并成同一次请求的绑定：同一张表、同一段窗口。 */
interface DatasetGroup {
  code: string
  tableId: string
  since: string
  until: string
  /** 列标识 → 要它的那些槽键。 */
  slots: Map<string, string[]>
}

/** 一份台账映射，外加它是不是这一拍才拉的及其缓存句柄。 */
interface TableIds {
  tables: ReadonlyMap<string, string>
  isFresh: boolean
  entry: TableCacheEntry
}

/**
 * 取一批台账列序列，按槽键回填结论。
 * ⚠ 一条失败不拖垮整批：解不出表的那几个槽落 `error`，其余照常出数。
 * @param requests 要取的那些绑定
 * @param signal 取消信号
 * @param nowMs 当前时刻，测试注入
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

/** 清掉台账映射缓存。⚠ 只给测试用。 */
export function __resetDatasetTables(): void {
  tableCache = null
}

/** 逐条拆开取数说明，拆不动的当场落 error。 */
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

/** 拆一条：身份串拆成编码 + 列标识，范围口径落成两个 ISO 串。 */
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

/** 解出 table_id 并按（表, 窗口）分组；解不出的落 error。 */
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
      // ⚠ 不预设原因：清单已经重取过一次，剩下的可能是编码写错了、表被删了、
      //   或者这个账号看不到它——挑一个说出来，用户就会照着那一个方向去查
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

/** 把一条拆好的绑定并进它该在的那一组。 */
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
 * 这一批要的编码都解得出吗？解不出的先当成缓存旧了，作废重取一次再判。
 * ⚠ 只在吃到缓存时重取：这一拍才拉回来的那份不必再拉一次。
 * ⚠ 重取失败不改判：本来解得出的那几条照常出数，解不出的仍旧按解不出说——
 * 为了一条编码把整批拖成取数失败，是拿一条坏绑定去换一屏图。
 * @param wanted 这一批拆好的绑定
 * @param signal 取消信号
 * @param nowMs 当前时刻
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

function invalidateTableCache(expected: TableCacheEntry | null): void {
  if (expected === null || tableCache === expected) tableCache = null
}

function isAbortError(caught: unknown): boolean {
  return caught instanceof DOMException && caught.name === 'AbortError'
}

/** 台账编码 → id，在 TTL 内复用缓存。 */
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

/** 全分页拉取台账清单，避免超过单页 200 张时误报无法解析。 */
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

function isNotFoundError(caught: unknown): boolean {
  return caught instanceof BizError && caught.status === 404
}

/** 解析序列点并过滤非法时间戳（NaN）。 */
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

/** 查序列遇 404 时失效目录缓存并按重建后的新台账 ID 重查一次。 */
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

/** 取一组，成败都落在这一组自己头上。 */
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

/** 整组取到了：逐槽发回各自那条序列。 */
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
        // ⚠ 台账反扫取的是最新那批，触顶砍掉的是更早那一段
        ...(isTruncated ? { truncatedSide: 'early' as const } : {}),
        isStale: false,
      })
    }
  }
  return found
}

/** 整组没取到：这一组的每个槽都说同一句为什么。 */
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

/** 取不到时说给人看的那句。 */
function failureText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}
