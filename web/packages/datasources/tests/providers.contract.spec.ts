/**
 * @fileoverview 内置数据源 provider、运算符表与错误码集合的一致性契约测试。
 */
import type { BindingSourceKind, DataSourceProvider } from '@dt/contracts'
import { BINDING_SOURCE_KINDS, COMPUTE_OPS } from '@dt/contracts'
import { beforeEach, describe, expect, it } from 'vitest'

import { computeValue, createComputedProvider } from '../src/computed/provider'
import type { DataSourceErrorCode } from '../src/errors'
import { DATA_SOURCE_ERROR_CODES } from '../src/errors'
import { createDatasetProvider } from '../src/dataset/provider'
import { createHistoryProvider } from '../src/history/provider'
import { createRealtimeProvider } from '../src/realtime/provider'
import {
  __resetProviders,
  getProvider,
  listProviders,
  registerProvider,
} from '../src/registry'
import { createStaticProvider } from '../src/static/provider'

// 错误码类型成员对照表
const ERROR_CODE_MEMBERS: Record<DataSourceErrorCode, true> = {
  'unknown-source-kind': true,
  'unsupported-subscribe': true,
  'unsupported-history': true,
  'invalid-query': true,
  'missing-static-value': true,
  'fetch-failed': true,
}

/** 构造全部内置数据源 provider 列表。 */
function builtinProviders(): DataSourceProvider[] {
  return [
    createRealtimeProvider({ subscribe: () => () => undefined }),
    createStaticProvider(),
    createComputedProvider(),
    createHistoryProvider({
      fetchHistory: () =>
        Promise.resolve({ points: [], isTruncated: false, isStale: false }),
    }),
    createDatasetProvider({
      fetchSeries: () =>
        Promise.resolve({ points: [], isTruncated: false, isStale: false }),
    }),
  ]
}

beforeEach(() => {
  __resetProviders()
})

/** 验证内置 provider 与来源种类集合一一对齐。 */
describe('内置 provider 与来源种类', () => {
  /** 验证每种来源都有且仅有一个内置实现。 */
  it('五种来源各有且只有一个内置实现', () => {
    const kinds = builtinProviders().map((provider) => provider.kind)

    expect([...kinds].sort()).toEqual([...BINDING_SOURCE_KINDS].sort())
  })

  /** 验证全部登记后每种来源均可查询到。 */
  it('全部登记后每种来源都取得到', () => {
    for (const provider of builtinProviders()) registerProvider(provider)

    const found = BINDING_SOURCE_KINDS.map(
      (kind: BindingSourceKind) => getProvider(kind).kind,
    )
    expect([...found]).toEqual([...BINDING_SOURCE_KINDS])
    expect(listProviders()).toHaveLength(BINDING_SOURCE_KINDS.length)
  })

  /** 验证所有内置 provider 均实现订阅与历史读取接口。 */
  it('每个 provider 都实现了订阅与读历史两件事', () => {
    for (const provider of builtinProviders()) {
      expect(typeof provider.subscribe).toBe('function')
      expect(typeof provider.readHistory).toBe('function')
    }
  })
})

/** 验证运算符集合均有对应求值实现。 */
describe('运算符实现表', () => {
  /** 验证所有运算符均能对合法输入求出结果。 */
  it('每个运算符都算得出值', () => {
    const values = { a: 6, b: 3 }

    for (const op of COMPUTE_OPS) {
      expect(computeValue({ op, inputs: ['a', 'b'] }, values)).not.toBeNull()
    }
  })
})

/** 验证错误码类型与运行时常量一致。 */
describe('取数错误码', () => {
  /** 验证类型成员键集合与运行时错误码数组相等。 */
  it('类型成员与运行时常量对齐', () => {
    expect(Object.keys(ERROR_CODE_MEMBERS).sort()).toEqual(
      [...DATA_SOURCE_ERROR_CODES].sort(),
    )
  })
})
