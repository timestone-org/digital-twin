/** @fileoverview 不支持订阅或历史查询的数据源能力拒绝函数。 */
import type { BindingSourceKind, Unsubscribe } from '@dt/contracts'

import { DataSourceError } from './errors'

/** 无操作退订函数。 */
const NOOP_UNSUBSCRIBE: Unsubscribe = () => undefined

/**
 * 拒绝不支持订阅的数据源订阅请求。
 * @param kind 数据源种类
 * @param nodeKeys 待订阅的点位键列表
 */
export function refuseSubscribe(
  kind: BindingSourceKind,
  nodeKeys: readonly string[],
): Unsubscribe {
  if (nodeKeys.length > 0) {
    throw new DataSourceError(
      'unsupported-subscribe',
      `${kind} 来源没有可订阅的点位，却收到 ${nodeKeys.length} 个：这条绑定接错了来源`,
    )
  }
  return NOOP_UNSUBSCRIBE
}

/**
 * 拒绝不支持历史查询的数据源请求。
 * @param kind 数据源种类
 */
export function refuseHistory(kind: BindingSourceKind): Promise<never> {
  return Promise.reject(
    new DataSourceError(
      'unsupported-history',
      `${kind} 来源不提供历史序列，无法获取历史数据。`,
    ),
  )
}
