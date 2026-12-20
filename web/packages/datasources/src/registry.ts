/**
 * @fileoverview 数据源 provider 注册表，提供按来源类型登记、查询、枚举与清空能力。
 */
import type { BindingSourceKind, DataSourceProvider } from '@dt/contracts'

import { DataSourceError } from './errors'

const providers = new Map<BindingSourceKind, DataSourceProvider>()

/**
 * 登记一个数据源 provider；同来源重复登记时覆盖前者。
 * @param provider 待登记的 provider 实例
 */
export function registerProvider(provider: DataSourceProvider): void {
  providers.set(provider.kind, provider)
}

/**
 * 按来源类型获取已登记的 provider；未登记时抛出错误。
 * @param kind 数据源类型
 */
export function getProvider(kind: BindingSourceKind): DataSourceProvider {
  const provider = providers.get(kind)
  if (provider === undefined) {
    throw new DataSourceError(
      'unknown-source-kind',
      `没有登记 ${kind} 来源的 provider`,
    )
  }
  return provider
}

/**
 * 判断指定来源类型是否已登记。
 * @param kind 数据源类型
 */
export function hasProvider(kind: BindingSourceKind): boolean {
  return providers.has(kind)
}

/** 按登记顺序返回全部已登记 provider 的副本。 */
export function listProviders(): readonly DataSourceProvider[] {
  return [...providers.values()]
}

/** 清空全部已登记的 provider，仅供测试使用。 */
export function __resetProviders(): void {
  providers.clear()
}
