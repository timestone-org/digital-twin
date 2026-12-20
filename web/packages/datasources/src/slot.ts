/**
 * @fileoverview 数据源取数结果信封，仅区分成功（`ok`）与失败（`error`）两种状态。
 */
import type { DataSourceError } from './errors'

/** 成功取数结果。 */
export interface DataSlotOk<TValue> {
  state: 'ok'
  value: TValue
}

/** 失败取数结果。 */
export interface DataSlotError {
  state: 'error'
  error: DataSourceError
}

/** 数据源取数结果联合类型。 */
export type DataSlot<TValue> = DataSlotOk<TValue> | DataSlotError

/**
 * 构造成功取数结果。
 * @param value 取数得到的值
 */
export function okSlot<TValue>(value: TValue): DataSlotOk<TValue> {
  return { state: 'ok', value }
}

/**
 * 构造失败取数结果。
 * @param error 失败原因错误对象
 */
export function errorSlot(error: DataSourceError): DataSlotError {
  return { state: 'error', error }
}
