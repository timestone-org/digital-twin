/**
 * @fileoverview 常量（`static`）数据源 provider 与常量取值函数。
 */
import type { DataSourceProvider } from '@dt/contracts'

import { refuseHistory, refuseSubscribe } from '../capability'
import { DataSourceError } from '../errors'
import type { DataSlot } from '../slot'
import { errorSlot, okSlot } from '../slot'

const KIND = 'static' // 常量数据源类型标识

/**
 * 解析常量绑定配置值，仅在未配置或为 null 时返回错误结果。
 * @param configured 绑定配置中的常量值
 */
export function resolveStaticValue(configured: unknown): DataSlot<unknown> {
  if (configured === undefined || configured === null) {
    return errorSlot(
      new DataSourceError('missing-static-value', 'static 绑定没有配置常量值'),
    )
  }
  return okSlot(configured)
}

/** 创建常量数据源 provider。 */
export function createStaticProvider(): DataSourceProvider {
  return {
    kind: KIND,
    subscribe: (nodeKeys) => refuseSubscribe(KIND, nodeKeys),
    readHistory: () => refuseHistory(KIND),
  }
}
