/** @fileoverview 台账标量按表合并读取最新生效值，采集桶超期时保留陈旧标记。 */
import type {
  DatasetColumn,
  DatasetLatest,
  DatasetTableSummary,
  Page,
} from '@dt/contracts'
import { parseDatasetBindingKey } from '@dt/contracts'
import type { BindingSlot } from '@dt/runtime'

import { PLATFORM_BASE_URL } from '@/config/app'

import { BizError, requestData, TransportError } from './client'

const TABLE_PAGE_SIZE = 200 // 台账目录分页大小
const REFRESH_TOLERANCE_MS = 60_000 // 聚合桶过期容差毫秒数
const HTTP_TOO_MANY_REQUESTS = 429 // 限流状态码

/** 单条台账列最新值的读数及陈旧控制信息。 */
export interface DatasetLatestValue {
  slot: BindingSlot
  staleAtMs?: number
  canRetain?: boolean
}

/** 按绑定键批量读取台账最新值的函数类型。 */
export type DatasetLatestReader = (
  keys: readonly string[],
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, DatasetLatestValue>>

/**
 * 判断读取失败后是否允许保留上次的陈旧值。
 * @param caught 捕获的异常对象
 */
export function canRetainDatasetLatest(caught: unknown): boolean {
  if (caught instanceof BizError)
    return caught.status >= 500 || caught.status === HTTP_TOO_MANY_REQUESTS
  return (
    caught instanceof TransportError &&
    (caught.status === 0 || caught.status >= 500)
  )
}

/**
 * 按台账列身份批量读取最新值。
 * @param keys 待读取的绑定键列表
 * @param signal 请求取消信号
 */
export async function readDatasetLatest(
  keys: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, DatasetLatestValue>> {
  const tables = await readTables(signal)
  const found = new Map<string, DatasetLatestValue>()
  const groups = new Map<string, string[]>()
  for (const key of keys) {
    const parts = parseDatasetBindingKey(key)
    if (parts === null) {
      found.set(key, failure('台账列身份必须是 ds:台账编码:列标识'))
      continue
    }
    const group = groups.get(parts.code) ?? []
    group.push(key)
    groups.set(parts.code, group)
  }
  const results = await Promise.allSettled(
    [...groups].map(async ([code, wanted]) => {
      const table = tables.get(code)
      if (table === undefined) {
        for (const key of wanted) found.set(key, failure(`台账不存在：${code}`))
        return
      }
      await readTable(table, wanted, found, signal)
    }),
  )
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason
  }
  return found
}

/**
 * 读取全部台账摘要并按编码建立映射。
 * @param signal 请求取消信号
 */
async function readTables(
  signal: AbortSignal,
): Promise<Map<string, DatasetTableSummary>> {
  const tables = new Map<string, DatasetTableSummary>()
  let page = 1
  while (true) {
    const result = await requestData<Page<DatasetTableSummary>>(
      '/dataset-tables',
      {
        baseUrl: PLATFORM_BASE_URL,
        query: { page, size: TABLE_PAGE_SIZE },
        signal,
      },
    )
    for (const table of result.items) tables.set(table.code, table)
    if (page * result.size >= result.total) return tables
    if (result.items.length === 0) throw new Error('台账目录分页未返回完整结果')
    page += 1
  }
}

/**
 * 读取指定台账全部列的编码集合。
 * @param tableId 台账标识
 * @param signal 请求取消信号
 */
async function readColumnKeys(
  tableId: string,
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  const columns = await requestData<readonly Pick<DatasetColumn, 'key'>[]>(
    `/dataset-tables/${tableId}/columns`,
    {
      baseUrl: PLATFORM_BASE_URL,
      signal,
    },
  )
  return new Set(columns.map((column) => column.key))
}

/**
 * 读取单张台账的最新行并写入结果映射。
 * @param table 台账摘要
 * @param keys 属于该台账的绑定键列表
 * @param found 结果写入映射
 * @param signal 请求取消信号
 */
async function readTable(
  table: DatasetTableSummary,
  keys: readonly string[],
  found: Map<string, DatasetLatestValue>,
  signal: AbortSignal,
): Promise<void> {
  try {
    const latest = await requestData<DatasetLatest>(
      `/dataset-tables/${table.id}/latest`,
      {
        baseUrl: PLATFORM_BASE_URL,
        signal,
      },
    )
    const values: Readonly<Record<string, unknown>> = {
      ...latest.values,
      ...latest.computed,
    }
    const needsSchema =
      latest.ts === null ||
      keys.some((key) => {
        const column = parseDatasetBindingKey(key)?.columnKey ?? ''
        return !Object.hasOwn(values, column)
      })
    const declaredColumns = needsSchema
      ? await readColumnKeys(table.id, signal)
      : null
    for (const key of keys) {
      found.set(key, valueOf(table, latest, values, declaredColumns, key))
    }
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught)
    for (const key of keys)
      found.set(key, {
        ...failure(`台账最新值取数失败：${message}`),
        canRetain: canRetainDatasetLatest(caught),
      })
  }
}

/**
 * 提取单个绑定键对应的最新值与陈旧时间信息。
 * @param table 台账摘要
 * @param latest 最新行响应
 * @param values 合并后的列值映射
 * @param declaredColumns 已核验的列编码集合
 * @param key 目标绑定键
 */
function valueOf(
  table: DatasetTableSummary,
  latest: DatasetLatest,
  values: Readonly<Record<string, unknown>>,
  declaredColumns: ReadonlySet<string> | null,
  key: string,
): DatasetLatestValue {
  const column = parseDatasetBindingKey(key)?.columnKey ?? ''
  if (declaredColumns !== null && !declaredColumns.has(column))
    return failure(`台账最新行缺少列：${column}`)
  if (latest.ts === null) return { slot: { state: 'ok', value: null } }
  const timestampMs = Date.parse(latest.ts)
  if (!Number.isFinite(timestampMs))
    return failure('台账最新行的时间格式不正确')
  const hasValue = Object.hasOwn(values, column)
  if (!hasValue && declaredColumns === null)
    return failure(`台账最新行缺少列：${column}`)
  return {
    slot: {
      state: 'ok',
      value: hasValue ? values[column] : null,
      timestampMs,
      dependsOnRealtime: false,
    },
    ...(table.collect_mode === 'aggregate'
      ? {
          staleAtMs:
            table.is_enabled === false
              ? 0
              : timestampMs +
                table.collect_interval_ms * 2 +
                REFRESH_TOLERANCE_MS,
        }
      : {}),
  }
}

/**
 * 构造错误状态的最新值结果。
 * @param message 错误说明
 */
function failure(message: string): DatasetLatestValue {
  return { slot: { state: 'error', message } }
}
