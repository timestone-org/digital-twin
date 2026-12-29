/** @fileoverview API 共用辅助函数与分页查询类型的行为契约测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BizError, TransportError, type RequestOptions } from '@/api/client'
import {
  describeError,
  idempotent,
  isRecord,
  onKnowledge,
  onPlatform,
  type PageQuery,
} from '@/api/helpers'
import * as idempotency from '@/api/idempotency'
import { KNOWLEDGE_BASE_URL, PLATFORM_BASE_URL } from '@/config/app'

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证服务前缀拼装辅助函数。 */
describe('onPlatform 与 onKnowledge', () => {
  /** 验证缺省参数时仅填充平台服务前缀。 */
  it('onPlatform 缺省参数返回平台服务前缀', () => {
    expect(onPlatform()).toEqual({ baseUrl: PLATFORM_BASE_URL })
  })

  /** 验证平台服务前缀保留其余选项、覆盖旧前缀且不修改入参。 */
  it('onPlatform 保留其余选项并覆盖原 baseUrl 且不修改原对象', () => {
    const controller = new AbortController()
    const input: RequestOptions = {
      method: 'POST',
      body: { name: 'demo' },
      query: { page: 1 },
      signal: controller.signal,
      anonymous: true,
      timeoutMs: 30_000,
      headers: { 'X-Test': '1' },
      baseUrl: '/custom',
    }
    const result = onPlatform(input)

    expect(result).toEqual({
      method: 'POST',
      body: { name: 'demo' },
      query: { page: 1 },
      signal: controller.signal,
      anonymous: true,
      timeoutMs: 30_000,
      headers: { 'X-Test': '1' },
      baseUrl: PLATFORM_BASE_URL,
    })
    expect(input.baseUrl).toBe('/custom')
  })

  /** 验证缺省参数时仅填充知识库服务前缀。 */
  it('onKnowledge 缺省参数返回知识库服务前缀', () => {
    expect(onKnowledge()).toEqual({ baseUrl: KNOWLEDGE_BASE_URL })
  })

  /** 验证知识库服务前缀保留其余选项并覆盖旧前缀。 */
  it('onKnowledge 保留其余选项并覆盖原 baseUrl', () => {
    const query: PageQuery = { page: 2, size: 20, sort: '-created_at' }
    const result = onKnowledge({ method: 'GET', query, baseUrl: '/other' })

    expect(result).toEqual({
      method: 'GET',
      query: { page: 2, size: 20, sort: '-created_at' },
      baseUrl: KNOWLEDGE_BASE_URL,
    })
  })
})

/** 验证幂等键请求头构造辅助函数。 */
describe('idempotent', () => {
  /** 验证显式传入幂等键时按原值构造请求头。 */
  it('显式传入幂等键时原样写入 Idempotency-Key', () => {
    expect(idempotent('fixed-key-1')).toEqual({
      'Idempotency-Key': 'fixed-key-1',
    })
  })

  /** 验证省略参数时自动生成非空幂等键。 */
  it('省略参数时自动生成新的幂等键', () => {
    const spy = vi
      .spyOn(idempotency, 'newIdempotencyKey')
      .mockReturnValueOnce('generated-key-1')

    expect(idempotent()).toEqual({ 'Idempotency-Key': 'generated-key-1' })
    expect(spy).toHaveBeenCalledTimes(1)
  })

  /** 验证未打桩时省略参数仍返回非空字符串幂等键。 */
  it('未打桩时省略参数产出非空幂等键', () => {
    const headers = idempotent()

    expect(headers['Idempotency-Key'].length).toBeGreaterThan(0)
  })
})

/** 验证普通对象类型守卫辅助函数。 */
describe('isRecord', () => {
  /** 验证普通对象与无原型对象被识别为记录对象。 */
  it('接受普通对象与空对象', () => {
    expect(isRecord({})).toBe(true)
    expect(isRecord({ a: 1, b: 'x' })).toBe(true)
    expect(isRecord(Object.create(null))).toBe(true)
  })

  /** 验证空值、数组、原始值与函数均被拒绝。 */
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['空数组', []],
    ['非空数组', [1, 2]],
    ['字符串', 'text'],
    ['数字', 42],
    ['布尔值', true],
    ['函数', () => undefined],
  ])('拒绝 %s', (_label, sample) => {
    expect(isRecord(sample)).toBe(false)
  })
})

/** 验证错误文本提取辅助函数。 */
describe('describeError', () => {
  /** 验证 Error 及其子类直接提取 message 属性。 */
  it('对 Error 及其子类返回 message', () => {
    expect(describeError(new Error('连接失败'))).toBe('连接失败')
    expect(describeError(new Error(''))).toBe('')
    expect(describeError(new BizError(41001, '项目不存在', 404, 't1'))).toBe(
      '项目不存在',
    )
    expect(describeError(new TransportError(502, '网关超时'))).toBe('网关超时')
  })

  /** 验证非 Error 值按字符串化结果返回。 */
  it.each([
    ['字符串', '直接报错', '直接报错'],
    ['数字', 500, '500'],
    ['null', null, 'null'],
    ['undefined', undefined, 'undefined'],
    ['普通对象', { reason: 'bad' }, '[object Object]'],
  ])('对非 Error 值 %s 执行字符串化', (_label, sample, expected) => {
    expect(describeError(sample)).toBe(expected)
  })
})
