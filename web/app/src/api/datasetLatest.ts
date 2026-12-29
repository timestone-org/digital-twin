/** @fileoverview 台账标量按编码批量读取最新生效值，采集桶超期时保留陈旧标记。 */
import type { DatasetBatchLatest, DatasetBatchLatestItem } from '@dt/contracts'
import { parseDatasetBindingKey } from '@dt/contracts'
import type { BindingSlot } from '@dt/runtime'

import { PLATFORM_BASE_URL } from '@/config/app'

import { BizError, requestData, TransportError } from './client'

const CODES_PER_BATCH = 100 // 单次批量查询的台账编码上限
const REFRESH_TOLERANCE_MS = 60_000 // 聚合桶过期容差毫秒数
const HTTP_TOO_MANY_REQUESTS = 429 // 限流状态码

/** 单条台账列最新值的读数及陈旧控制信息。 */
export interface DatasetLatestValue {
  slot: BindingSlot
  staleAtMs?: number
  canRetain?: boolean
}

/** 归属同一台账的绑定键与已解析列标识。 */
interface WantedColumn {
  key: string
  columnKey: string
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
  const found = new Map<string, DatasetLatestValue>()
  const groups = new Map<string, WantedColumn[]>()
  for (const key of keys) {
    const parts = parseDatasetBindingKey(key)
    if (parts === null) {
      found.set(key, failure('台账列身份必须是 ds:台账编码:列标识'))
      continue
    }
    const group = groups.get(parts.code) ?? []
    group.push({ key, columnKey: parts.columnKey })
    groups.set(parts.code, group)
  }
  const codes = [...groups.keys()]
  if (codes.length === 0) return found
  const batches = chunkCodes(codes, CODES_PER_BATCH)
  await Promise.all(
    batches.map(async (batch) => {
      await fetchBatch(batch, groups, found, signal)
    }),
  )
  return found
}

/**
 * 按上限将台账编码切分为若干请求批次。
 * @param codes 去重后的台账编码列表
 * @param size 单批编码数量上限
 */
function chunkCodes(codes: readonly string[], size: number): string[][] {
  const chunks: string[][] = []
  for (let at = 0; at < codes.length; at += size) {
    chunks.push(codes.slice(at, at + size))
  }
  return chunks
}

/**
 * 拉取一批台账的最新值并将各列结果写入目标映射。
 * @param codes 本批台账编码列表
 * @param groups 按台账编码分组的绑定键与列标识列表
 * @param found 结果写入映射
 * @param signal 请求取消信号
 */
async function fetchBatch(
  codes: readonly string[],
  groups: ReadonlyMap<string, readonly WantedColumn[]>,
  found: Map<string, DatasetLatestValue>,
  signal: AbortSignal,
): Promise<void> {
  try {
    const result = await requestData<DatasetBatchLatest>(
      '/dataset-tables:batch-latest',
      {
        method: 'POST',
        baseUrl: PLATFORM_BASE_URL,
        body: { codes },
        signal,
      },
    )
    const byCode = new Map(result.items.map((item) => [item.code, item]))
    for (const code of codes) {
      const wanted = groups.get(code) ?? []
      const item = byCode.get(code)
      if (item === undefined || item.is_missing) {
        for (const entry of wanted)
          found.set(entry.key, failure(`台账不存在：${code}`))
        continue
      }
      absorbTable(item, wanted, found)
    }
  } catch (caught) {
    if (signal.aborted) throw caught
    const message = caught instanceof Error ? caught.message : String(caught)
    const canRetain = canRetainDatasetLatest(caught)
    for (const code of codes) {
      for (const entry of groups.get(code) ?? []) {
        found.set(entry.key, {
          ...failure(`台账最新值取数失败：${message}`),
          canRetain,
        })
      }
    }
  }
}

/**
 * 将单张台账的批量最新值条目展开为各绑定键结果。
 * @param item 批量响应中的单表条目
 * @param wanted 属于该台账的绑定键与列标识列表
 * @param found 结果写入映射
 */
function absorbTable(
  item: DatasetBatchLatestItem,
  wanted: readonly WantedColumn[],
  found: Map<string, DatasetLatestValue>,
): void {
  const values: Readonly<Record<string, unknown>> = {
    ...item.values,
    ...item.computed,
  }
  const declaredColumns = new Set(item.column_keys)
  for (const { key, columnKey } of wanted) {
    found.set(key, valueOf(item, values, declaredColumns, columnKey))
  }
}

/**
 * 提取单个列标识对应的最新值与陈旧时间信息。
 * @param item 单表批量最新值条目
 * @param values 合并后的列值映射
 * @param declaredColumns 已声明的列编码集合
 * @param column 目标列标识
 */
function valueOf(
  item: DatasetBatchLatestItem,
  values: Readonly<Record<string, unknown>>,
  declaredColumns: ReadonlySet<string>,
  column: string,
): DatasetLatestValue {
  if (!declaredColumns.has(column))
    return failure(`台账最新行缺少列：${column}`)
  if (item.ts === null) return { slot: { state: 'ok', value: null } }
  const timestampMs = Date.parse(item.ts)
  if (!Number.isFinite(timestampMs))
    return failure('台账最新行的时间格式不正确')
  const hasValue = Object.hasOwn(values, column)
  return {
    slot: {
      state: 'ok',
      value: hasValue ? values[column] : null,
      timestampMs,
      dependsOnRealtime: false,
    },
    ...(item.collect_mode === 'aggregate' && item.collect_interval_ms !== null
      ? {
          staleAtMs:
            item.is_enabled === false
              ? 0
              : timestampMs +
                item.collect_interval_ms * 2 +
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
