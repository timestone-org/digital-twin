/** @fileoverview 解码台账实时推送帧中的标量最新值条目与变更事件条目，并生成台账订阅主题。 */
import type { DatasetLatestValue } from '@/api/datasetLatest'

const KIND_DATASET = 'dataset' // 台账标量最新值推送类别
const KIND_DATASET_CHANGED = 'dataset_changed' // 台账数据变更通知类别
const DEFAULT_ERROR = '台账绑定暂不可用' // 缺省台账推送错误提示

/** 解码后的台账标量实时推送条目。 */
export interface DecodedDatasetItem {
  datasetKey: string
  tableCode: string
  value: DatasetLatestValue
}

/** 解码后的台账数据变更通知事件。 */
export interface DatasetChangeEvent {
  tableCode: string
  tableId?: string
  ts: string | null
}

/**
 * 判断未知值是否为普通键值对象。
 * @param value 待检查的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 解码错误状态的台账标量条目。
 * @param item 原始推送条目对象
 * @param datasetKey 台账列绑定键
 * @param tableCode 台账编码
 */
function decodeDatasetError(
  item: Record<string, unknown>,
  datasetKey: string,
  tableCode: string,
): DecodedDatasetItem {
  const reason = item.errorMessage
  const message =
    typeof reason === 'string' && reason.trim() !== '' ? reason : DEFAULT_ERROR
  return {
    datasetKey,
    tableCode,
    value: { slot: { state: 'error', message } },
  }
}

/**
 * 解码正常状态的台账标量读数条目。
 * @param item 原始推送条目对象
 * @param datasetKey 台账列绑定键
 * @param tableCode 台账编码
 */
function decodeDatasetReading(
  item: Record<string, unknown>,
  datasetKey: string,
  tableCode: string,
): DecodedDatasetItem | null {
  if (!('value' in item)) return null
  const timestampMs = item.timestampMs
  if (timestampMs === null || timestampMs === undefined) {
    return {
      datasetKey,
      tableCode,
      value: { slot: { state: 'ok', value: item.value ?? null } },
    }
  }
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) {
    return null
  }
  const staleAtMs = item.staleAtMs
  return {
    datasetKey,
    tableCode,
    value: {
      slot: {
        state: 'ok',
        value: item.value,
        timestampMs,
        dependsOnRealtime: false,
      },
      ...(typeof staleAtMs === 'number' && Number.isFinite(staleAtMs)
        ? { staleAtMs }
        : {}),
    },
  }
}

/**
 * 解码单条台账标量最新值条目，形状不合法时返回 null。
 * @param item 原始推送条目
 */
export function decodeDatasetItem(item: unknown): DecodedDatasetItem | null {
  if (!isRecord(item) || item.kind !== KIND_DATASET) return null
  const datasetKey = item.datasetKey
  const tableCode = item.tableCode
  if (typeof datasetKey !== 'string' || datasetKey === '') return null
  if (typeof tableCode !== 'string') return null
  if (item.state === 'error') {
    return decodeDatasetError(item, datasetKey, tableCode)
  }
  if (item.state !== 'ok') return null
  return decodeDatasetReading(item, datasetKey, tableCode)
}

/**
 * 解码单条台账变更通知条目，形状不合法时返回 null。
 * @param item 原始推送条目
 */
export function decodeDatasetChange(item: unknown): DatasetChangeEvent | null {
  if (!isRecord(item) || item.kind !== KIND_DATASET_CHANGED) return null
  const tableCode = item.tableCode
  if (typeof tableCode !== 'string' || tableCode === '') return null
  const tableId = item.tableId
  const ts = item.ts
  return {
    tableCode,
    ...(typeof tableId === 'string' && tableId !== '' ? { tableId } : {}),
    ts: typeof ts === 'string' ? ts : null,
  }
}

/**
 * 解码推送帧载荷中的全部合法台账标量条目。
 * @param payload 推送帧载荷
 */
export function decodeDatasetItems(payload: unknown): DecodedDatasetItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return []
  const decoded: DecodedDatasetItem[] = []
  for (const item of payload.items) {
    const one = decodeDatasetItem(item)
    if (one !== null) decoded.push(one)
  }
  return decoded
}

/**
 * 解码推送帧载荷中的全部合法台账变更事件条目。
 * @param payload 推送帧载荷
 */
export function decodeDatasetChanges(payload: unknown): DatasetChangeEvent[] {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return []
  const decoded: DatasetChangeEvent[] = []
  for (const item of payload.items) {
    const one = decodeDatasetChange(item)
    if (one !== null) decoded.push(one)
  }
  return decoded
}

/**
 * 生成指定台账的实时变更推送主题名。
 * @param tableId 台账主键标识
 */
export function datasetTopic(tableId: string): string {
  return `dataset:${tableId}`
}
