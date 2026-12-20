/** @fileoverview 台账公式库接口的路径、前缀、方法、载荷与幂等键契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as formulas from '@/api/datasetFormulas'
import { PLATFORM_BASE_URL } from '@/config/app'

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>
let requestDataMock: ReturnType<typeof vi.fn<typeof client.requestData>>

beforeEach(() => {
  requestMock = vi.fn<typeof client.request>().mockResolvedValue(null)
  requestDataMock = vi.fn<typeof client.requestData>().mockResolvedValue([])
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestDataMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 获取指定请求模拟函数最近一次调用的路径与配置。
 * @param mock 请求模拟函数
 */
function lastCall(
  mock: ReturnType<typeof vi.fn>,
): [string, Record<string, unknown>] {
  const args = mock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

// 示例公式草稿载荷
const DRAFT = {
  code: '折标煤',
  name: '折标煤',
  category: 'energy',
  expression: '{电耗} * 0.1229',
  params: [],
  description: null,
}

/** 验证全部公式库接口均使用平台服务前缀。 */
describe('每一条都打 platform 前缀', () => {
  /** 验证指定公式库接口请求包含平台服务前缀。 */
  it.each([
    ['listDatasetFormulas', () => formulas.listDatasetFormulas()],
    ['listDatasetFormulaUsages', () => formulas.listDatasetFormulaUsages('f1')],
    ['createDatasetFormula', () => formulas.createDatasetFormula(DRAFT)],
    [
      'updateDatasetFormula',
      () => formulas.updateDatasetFormula('f1', { name: '改' }),
    ],
    ['restoreDatasetFormula', () => formulas.restoreDatasetFormula('f1')],
    ['deleteDatasetFormula', () => formulas.deleteDatasetFormula('f1')],
  ])('%s', async (_name, run) => {
    await run()
    const mock =
      requestDataMock.mock.calls.length > 0 ? requestDataMock : requestMock
    const [, options] = lastCall(mock)
    expect(options.baseUrl).toBe(PLATFORM_BASE_URL)
  })
})

/** 验证公式库增删改查与恢复接口契约。 */
describe('公式库的读写', () => {
  /** 验证公式列表路径且不携带分页参数。 */
  it('列表就是资源复数，且不带翻页参数——后端不分页', async () => {
    await formulas.listDatasetFormulas()
    const [path, options] = lastCall(requestDataMock)
    expect(path).toBe('/formulas')
    expect(options.query).toBeUndefined()
  })

  /** 验证引用反查使用子资源 GET 路径。 */
  it('引用反查是子资源而不是动作端点', async () => {
    await formulas.listDatasetFormulaUsages('f1')
    const [path, options] = lastCall(requestDataMock)
    expect(path).toBe('/formulas/f1/usages')
    expect(options.method).toBeUndefined()
  })

  /** 验证新建公式使用 POST 并携带指定幂等键。 */
  it('新建走 POST，带上标识与形参表，且带幂等键', async () => {
    await formulas.createDatasetFormula(DRAFT, 'key-1')
    const [path, options] = lastCall(requestDataMock)
    expect(path).toBe('/formulas')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual(DRAFT)
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-1' })
  })

  /** 验证更新公式使用 PATCH 且不提交编码字段。 */
  it('改一条走 PATCH，且**不带** code——它建后不可改', async () => {
    await formulas.updateDatasetFormula('f1', { name: '新名' }, 'key-2')
    const [path, options] = lastCall(requestDataMock)
    expect(path).toBe('/formulas/f1')
    expect(options.method).toBe('PATCH')
    expect(options.body).not.toHaveProperty('code')
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-2' })
  })

  /** 验证停用公式通过 PATCH 提交启用状态字段。 */
  it('停用也是一次 PATCH：它与改口径共用同一个端点', async () => {
    await formulas.updateDatasetFormula('f1', { is_enabled: false })
    const [, options] = lastCall(requestDataMock)
    expect(options.body).toEqual({ is_enabled: false })
  })

  /** 验证恢复默认口径调用 POST 动作端点。 */
  it('恢复出厂口径是动作端点，必须是 POST', async () => {
    await formulas.restoreDatasetFormula('f1', 'key-3')
    const [path, options] = lastCall(requestDataMock)
    expect(path).toBe('/formulas/f1:restore')
    expect(options.method).toBe('POST')
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-3' })
  })

  /** 验证删除公式使用无响应体请求入口并携带幂等键。 */
  it('⚠ 删除走 request 而不是 requestData：它回 204，没有 data', async () => {
    await formulas.deleteDatasetFormula('f1', 'key-4')
    const [path, options] = lastCall(requestMock)
    expect(path).toBe('/formulas/f1')
    expect(options.method).toBe('DELETE')
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-4' })
    expect(requestDataMock).not.toHaveBeenCalled()
  })

  /** 验证删除公式不携带强制删除查询参数。 */
  it('⚠ 删除不给 force：后端没有这个出口，界面也不许造一个', async () => {
    await formulas.deleteDatasetFormula('f1')
    const [, options] = lastCall(requestMock)
    expect(options.query).toBeUndefined()
  })

  /** 验证未提供幂等键时每次请求自动生成不同键。 */
  it('不传幂等键时自己生成一个，且两次不一样', async () => {
    await formulas.createDatasetFormula(DRAFT)
    const first = lastCall(requestDataMock)[1].headers
    await formulas.createDatasetFormula(DRAFT)
    const second = lastCall(requestDataMock)[1].headers
    expect(first).not.toEqual(second)
  })
})
