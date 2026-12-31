/** @fileoverview 数据源错误类、错误码集合与类型守卫的单元测试。 */
import { describe, expect, it } from 'vitest'

import {
  DATA_SOURCE_ERROR_CODES,
  DataSourceError,
  isDataSourceError,
  type DataSourceErrorCode,
} from '@/runtime/dataSourceError'

// 错误码类型成员对照表
const ERROR_CODE_MEMBERS: Record<DataSourceErrorCode, true> = {
  'unknown-source-kind': true,
  'unsupported-subscribe': true,
  'unsupported-history': true,
  'invalid-query': true,
  'missing-static-value': true,
  'fetch-failed': true,
}

/** 验证 DataSourceError 属性、cause 链、错误码列表与类型守卫。 */
describe('取数错误', () => {
  /** 验证错误实例包含预期错误码、名称与消息。 */
  it('带原因码与可辨认的名字', () => {
    const error = new DataSourceError('invalid-query', '时间窗左右颠倒')

    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBe('invalid-query')
    expect(error.name).toBe('DataSourceError')
    expect(error.message).toBe('时间窗左右颠倒')
    expect(error.cause).toBeUndefined()
  })

  /** 验证构造时传入的原始错误保留在 cause 上。 */
  it('包装外层错误时保住原始错误', () => {
    const cause = new Error('502 Bad Gateway')
    const error = new DataSourceError('fetch-failed', '历史取数失败', {
      cause,
    })

    expect(error.cause).toBe(cause)
  })

  /** 验证错误码集合与约定列表及类型成员一致。 */
  it('原因码是这六种且与类型成员对齐', () => {
    expect([...DATA_SOURCE_ERROR_CODES]).toEqual([
      'unknown-source-kind',
      'unsupported-subscribe',
      'unsupported-history',
      'invalid-query',
      'missing-static-value',
      'fetch-failed',
    ])
    expect(Object.keys(ERROR_CODE_MEMBERS).sort()).toEqual(
      [...DATA_SOURCE_ERROR_CODES].sort(),
    )
  })

  /** 验证 isDataSourceError 仅识别 DataSourceError 实例。 */
  it('只认自家错误，普通 Error 不算', () => {
    expect(isDataSourceError(new DataSourceError('invalid-query', '坏'))).toBe(
      true,
    )
    expect(isDataSourceError(new Error('坏'))).toBe(false)
    expect(isDataSourceError('坏')).toBe(false)
    expect(isDataSourceError(null)).toBe(false)
  })
})
