/**
 * @fileoverview 数据源 provider 注册表的单元测试。
 */
import type { BindingSourceKind, DataSourceProvider } from '@dt/contracts'
import { beforeEach, describe, expect, it } from 'vitest'

import { DataSourceError } from '../src/errors'
import {
  __resetProviders,
  getProvider,
  hasProvider,
  listProviders,
  registerProvider,
} from '../src/registry'

/**
 * 创建指定来源类型的占位 provider。
 * @param kind 数据源类型
 */
function fakeProvider(kind: BindingSourceKind): DataSourceProvider {
  return {
    kind,
    subscribe: () => () => undefined,
    readHistory: () =>
      Promise.resolve({ points: [], isTruncated: false, isStale: false }),
  }
}

/**
 * 执行回调并返回捕获的异常对象，未抛错时返回 null。
 * @param run 待执行的函数
 */
function caught(run: () => unknown): unknown {
  try {
    run()
    return null
  } catch (error) {
    return error
  }
}

beforeEach(() => {
  __resetProviders()
})

/** 验证 provider 注册表的登记、覆盖、查询、枚举与清空能力。 */
describe('provider 注册表', () => {
  /** 验证已登记来源可按类型取回同一实例。 */
  it('登记过的来源按种类取回同一个实现', () => {
    const provider = fakeProvider('opcua')
    registerProvider(provider)

    expect(getProvider('opcua')).toBe(provider)
  })

  /** 验证同来源重复登记时后者覆盖前者。 */
  it('同一种来源重复登记以后者为准', () => {
    registerProvider(fakeProvider('static'))
    const next = fakeProvider('static')
    registerProvider(next)

    expect(getProvider('static')).toBe(next)
    expect(listProviders()).toHaveLength(1)
  })

  /** 验证查询未登记来源时抛出 unknown-source-kind 错误。 */
  it('未登记的来源取用时抛出 unknown-source-kind', () => {
    expect(() => getProvider('archive')).toThrow(DataSourceError)
    expect(caught(() => getProvider('archive'))).toMatchObject({
      code: 'unknown-source-kind',
    })
  })

  /** 验证 hasProvider 准确反映来源登记状态且不抛错。 */
  it('未登记的来源用 hasProvider 问不抛也不误报', () => {
    expect(hasProvider('computed')).toBe(false)
    registerProvider(fakeProvider('computed'))
    expect(hasProvider('computed')).toBe(true)
  })

  /** 验证 listProviders 按登记顺序返回副本。 */
  it('列出全部 provider 时按登记先后给出副本', () => {
    const first = fakeProvider('opcua')
    const second = fakeProvider('archive')
    registerProvider(first)
    registerProvider(second)

    const listed = listProviders()
    expect(listed).toEqual([first, second])

    const copy = [...listed]
    copy.pop()
    expect(listProviders()).toHaveLength(2)
  })

  /** 验证清空注册表后无任何已登记来源。 */
  it('清空之后一个来源都不认', () => {
    registerProvider(fakeProvider('static'))
    __resetProviders()

    expect(listProviders()).toEqual([])
    expect(hasProvider('static')).toBe(false)
  })
})
