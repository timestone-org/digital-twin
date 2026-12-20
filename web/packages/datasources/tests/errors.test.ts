/**
 * @fileoverview 数据源错误类、错误码集合及错误描述工具的单元测试。
 */
import { describe, expect, it } from 'vitest'

import {
  DATA_SOURCE_ERROR_CODES,
  DataSourceError,
  describeError,
  isDataSourceError,
} from '../src/errors'

/** 验证 DataSourceError 属性、cause 链、错误码列表与类型守卫。 */
describe('取数错误', () => {
  /** 验证错误实例包含预期错误码、名称与消息。 */
  it('带原因码与可辨认的名字', () => {
    const error = new DataSourceError('invalid-query', '时间窗左右颠倒')

    expect(error.code).toBe('invalid-query')
    expect(error.name).toBe('DataSourceError')
    expect(error.message).toBe('时间窗左右颠倒')
  })

  /** 验证构造时传入的原始错误保留在 cause 上。 */
  it('包装外层错误时保住原始错误', () => {
    const cause = new Error('502 Bad Gateway')
    const error = new DataSourceError('fetch-failed', '历史取数失败', {
      cause,
    })

    expect(error.cause).toBe(cause)
  })

  /** 验证错误码集合与约定列表一致。 */
  it('原因码是这六种', () => {
    expect([...DATA_SOURCE_ERROR_CODES]).toEqual([
      'unknown-source-kind',
      'unsupported-subscribe',
      'unsupported-history',
      'invalid-query',
      'missing-static-value',
      'fetch-failed',
    ])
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

/** 验证 describeError 对各类抛出值的格式化行为。 */
describe('把 catch 到的值说成一句话', () => {
  /** 验证 Error 实例返回其 message 字段。 */
  it('Error 取它的 message', () => {
    expect(describeError(new Error('连接被拒'))).toBe('连接被拒')
  })

  /** 验证非 Error 值转换为字符串。 */
  it('非 Error 值原样转成字符串', () => {
    expect(describeError('超时')).toBe('超时')
    expect(describeError(404)).toBe('404')
    expect(describeError(undefined)).toBe('undefined')
  })
})
