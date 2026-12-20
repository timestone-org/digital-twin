/** @fileoverview 数据源错误码、统一错误类型与错误判定/格式化辅助函数。 */

// 数据源错误码枚举清单
export const DATA_SOURCE_ERROR_CODES = [
  'unknown-source-kind',
  'unsupported-subscribe',
  'unsupported-history',
  'invalid-query',
  'missing-static-value',
  'fetch-failed',
] as const
/** 数据源错误码联合类型。 */
export type DataSourceErrorCode = (typeof DATA_SOURCE_ERROR_CODES)[number]

/** 数据源取数失败错误。 */
export class DataSourceError extends Error {
  readonly code: DataSourceErrorCode

  /**
   * 构造数据源错误实例。
   * @param code 错误码
   * @param message 错误说明
   * @param options 标准错误选项
   */
  constructor(
    code: DataSourceErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'DataSourceError'
    this.code = code
  }
}

/**
 * 判断未知值是否为数据源错误实例。
 * @param value 待判断的值
 */
export function isDataSourceError(value: unknown): value is DataSourceError {
  return value instanceof DataSourceError
}

/**
 * 将未知异常值转换为可读文本。
 * @param value 待转换的异常值
 */
export function describeError(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}
