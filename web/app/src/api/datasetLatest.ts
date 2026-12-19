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

const TABLE_PAGE_SIZE = 200
const REFRESH_TOLERANCE_MS = 60_000
const HTTP_TOO_MANY_REQUESTS = 429

export interface DatasetLatestValue {
  slot: BindingSlot
  staleAtMs?: number
  canRetain?: boolean
}

export type DatasetLatestReader = (
  keys: readonly string[],
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, DatasetLatestValue>>

/** 只有网络中断、限流或服务端暂态错误才允许保留陈旧值。 */
export function canRetainDatasetLatest(caught: unknown): boolean {
  if (caught instanceof BizError)
    return caught.status >= 500 || caught.status === HTTP_TOO_MANY_REQUESTS
  return (
    caught instanceof TransportError &&
    (caught.status === 0 || caught.status >= 500)
  )
}

/** 按台账列身份取最新值；一张表失败不影响其它表。 */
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

/** 翻完目录，避免将第二页之后的表误报为不存在。 */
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

/** 同表所有列共享一次 latest；仅在空表或稀疏缺键时按表拉一次列定义核验列是否存在。 */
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

/** latest 的 values 已含人工修正，公式结果独立放在 computed。 */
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

function failure(message: string): DatasetLatestValue {
  return { slot: { state: 'error', message } }
}
