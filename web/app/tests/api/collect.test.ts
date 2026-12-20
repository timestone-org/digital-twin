/** @fileoverview 数据采集配置接口的路径、前缀、方法与幂等键契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as collect from '@/api/collect'

const PLATFORM_PREFIX = '/api/v1/platform' // 平台服务接口前缀

let requestMock: ReturnType<typeof vi.fn<typeof client.requestData>>
let rawRequestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi.fn<typeof client.requestData>().mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })
  rawRequestMock = vi.fn<typeof client.request>().mockResolvedValue(undefined)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
  vi.spyOn(client, 'request').mockImplementation(rawRequestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次解信封请求的路径与配置。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 获取最近一次原始请求的路径与配置。 */
function rawCall(): [string, Record<string, unknown>] {
  const args = rawRequestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/**
 * 读取请求配置中的幂等键请求头。
 * @param options 请求配置对象
 */
function headerOf(options: Record<string, unknown>): string | undefined {
  const headers = options.headers as Record<string, string> | undefined
  return headers?.['Idempotency-Key']
}

/** 验证点位管理相关接口契约。 */
describe('点位', () => {
  /** 验证点位列表请求使用平台前缀与正确路径。 */
  it('打在 platform 前缀的 collect-points 上', async () => {
    await collect.listPoints()
    const [path, options] = call()

    expect(path).toBe('/collect-points')
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
  })

  /** 验证数据源筛选与关键字参数按接口字段名传递。 */
  it('数据源与关键字下发成 snake_case 的查询参数', async () => {
    await collect.listPoints({ sourceId: 's1', q: '温度', page: 2, size: 10 })

    expect(call()[1].query).toEqual({
      source_id: 's1',
      q: '温度',
      page: 2,
      size: 10,
    })
  })

  /** 验证取消信号透传至请求配置。 */
  it('带取消信号时透传下去，连着敲关键字才掐得掉在途请求', async () => {
    const controller = new AbortController()
    await collect.listPoints({}, controller.signal)

    expect(call()[1].signal).toBe(controller.signal)
  })

  /** 验证各采集状态均能与其它查询条件一同传递。 */
  it.each(['abnormal', 'waiting', 'stale', 'good'] as const)(
    '状态 %s 与关键词、数据源和分页一起发给后端',
    async (status) => {
      await collect.listPoints({
        sourceId: 's1',
        q: '温度',
        status,
        page: 2,
        size: 10,
      })
      expect(call()[1].query).toEqual({
        source_id: 's1',
        q: '温度',
        status,
        page: 2,
        size: 10,
      })
    },
  )

  /** 验证全部状态查询时省略状态筛选参数。 */
  it('全部状态沿用不传状态参数的兼容查询', async () => {
    await collect.listPoints({ status: 'all' })
    expect(call()[1].query).not.toHaveProperty('status')
  })

  /** 验证未提供取消信号时不写入该字段。 */
  it('不给取消信号时不塞一个 undefined 进去', async () => {
    await collect.listPoints()

    expect('signal' in call()[1]).toBe(false)
  })

  /** 验证批量创建点位使用 POST 并携带指定幂等键。 */
  it('批量建点带幂等键，重试才不会建出两批', async () => {
    await collect.createPoints({ source_id: 's1', items: [] }, 'key-1')
    const [path, options] = call()

    expect([path, options.method]).toEqual(['/collect-points', 'POST'])
    expect(headerOf(options)).toBe('key-1')
  })

  /** 验证未提供幂等键时自动生成非空幂等键。 */
  it('不给幂等键时自己生成一个，绝不空着发出去', async () => {
    await collect.createPoints({ source_id: 's1', items: [] })

    expect(headerOf(call()[1])).toBeTruthy()
  })

  /** 验证更新点位使用 PATCH 并仅提交变更字段。 */
  it('改点位走 PATCH，缺省的字段不动', async () => {
    await collect.updatePoint('p1', { name: '新名字' })
    const [path, options] = call()

    expect([path, options.method]).toEqual(['/collect-points/p1', 'PATCH'])
    expect(options.body).toEqual({ name: '新名字' })
  })

  /** 验证删除单个点位使用 DELETE 原始请求。 */
  it('删点位走 DELETE 且不解信封', async () => {
    await collect.deletePoint('p1')
    const [path, options] = rawCall()

    expect([path, options.method, options.baseUrl]).toEqual([
      '/collect-points/p1',
      'DELETE',
      PLATFORM_PREFIX,
    ])
  })

  /** 验证批量删除点位调用批量删除动作端点。 */
  it('批量删点打动作端点，选中的 id 原样成组发出去', async () => {
    await collect.deletePoints(['p1', 'p2'])
    const [path, options] = rawCall()

    expect([path, options.method, options.baseUrl]).toEqual([
      '/collect-points:batch-delete',
      'POST',
      PLATFORM_PREFIX,
    ])
    expect(options.body).toEqual({ point_ids: ['p1', 'p2'], is_forced: false })
  })

  /** 验证强制删除标记显式写入请求体。 */
  it('⚠ 强删要显式写进请求体——漏了它后端会照常拦下被绑着的点位', async () => {
    await collect.deletePoints(['p1'], true)

    expect(rawCall()[1].body).toEqual({ point_ids: ['p1'], is_forced: true })
  })

  /** 验证下发写值调用写值动作端点并携带幂等键。 */
  it('下发写值打动作端点并带幂等键', async () => {
    await collect.writePoint('p1', 42, 'key-w')
    const [path, options] = call()

    expect([path, options.method]).toEqual(['/collect-points/p1:write', 'POST'])
    expect(options.body).toEqual({ value: 42 })
    expect(headerOf(options)).toBe('key-w')
  })

  /** 验证假值写值不会被当作缺失字段忽略。 */
  it('写值 0 与 false 照样发出去，不被当成「没填」', async () => {
    await collect.writePoint('p1', false)

    expect(call()[1].body).toEqual({ value: false })
  })
})

/** 验证数据源与客户端证书管理接口契约。 */
describe('数据源', () => {
  /** 验证创建与替换客户端证书的端点、载荷及独立幂等键。 */
  it('创建和换证分别提交，换证携带用户确认过的指纹', async () => {
    const signal = new AbortController().signal
    await collect.createOpcuaClientCertificate(signal)
    const [createPath, creation] = call()
    expect(createPath).toBe('/collect-sources:create-client-certificate')
    expect(creation.method).toBe('POST')
    expect(headerOf(creation)).toBeTruthy()
    const sha256 = 'a'.repeat(64)
    await collect.replaceOpcuaClientCertificate(sha256, signal)
    const [replacePath, change] = call()
    expect(replacePath).toBe('/collect-sources:replace-client-certificate')
    expect(change.body).toEqual({ expected_sha256: sha256, confirmed: true })
    expect(headerOf(change)).toBeTruthy()
    expect(headerOf(change)).not.toBe(headerOf(creation))
  })

  /** 验证读取客户端证书时保留未签发的空结果。 */
  it('按采集器读取现有公钥证书，并保留未签发的空值', async () => {
    rawRequestMock.mockResolvedValueOnce(null)
    const { signal } = new AbortController()
    expect(await collect.readOpcuaClientCertificate(signal)).toBeNull()
    expect(rawCall()).toEqual([
      '/collect-sources:read-client-certificate',
      { baseUrl: PLATFORM_PREFIX, method: 'POST', signal },
    ])
  })

  /** 验证数据源列表请求指向正确资源路径。 */
  it('打在 collect-sources 上', async () => {
    await collect.listSources({ q: '一号' })

    expect(call()[0]).toBe('/collect-sources')
  })

  /** 验证协议与启用状态筛选按接口字段名传递。 */
  it('协议与启用态下发成 snake_case', async () => {
    await collect.listSources({ protocol: 'opcua', isEnabled: false })

    expect(call()[1].query).toMatchObject({
      protocol: 'opcua',
      is_enabled: false,
    })
  })

  /** 验证创建数据源时携带指定幂等键。 */
  it('建数据源带幂等键', async () => {
    await collect.createSource(
      {
        name: '一号采集',
        code: 'plant1',
        protocol: 'opcua',
        endpoint: 'opc.tcp://10.0.0.2:4840',
      },
      'key-s',
    )

    expect(headerOf(call()[1])).toBe('key-s')
  })

  /** 验证更新数据源使用 PATCH 方法。 */
  it('改数据源走 PATCH', async () => {
    await collect.updateSource('s1', { is_enabled: false })
    const [path, options] = call()

    expect([path, options.method]).toEqual(['/collect-sources/s1', 'PATCH'])
  })

  /** 验证连通性测试调用对应动作端点。 */
  it('连通性测试打动作端点', async () => {
    await collect.testSource('s1')
    const [path, options] = call()

    expect([path, options.method]).toEqual(['/collect-sources/s1:test', 'POST'])
  })

  /** 验证浏览地址空间时将父节点写入请求体。 */
  it('浏览地址空间把 parent 放在请求体里', async () => {
    await collect.browseSource('s1', 'ns=2;s=Plant')
    const [path, options] = call()

    expect(path).toBe('/collect-sources/s1:browse')
    expect(options.body).toEqual({ parent: 'ns=2;s=Plant', limit: 200 })
  })

  /** 验证从根节点浏览时显式传递空父节点。 */
  it('从根开始浏览时 parent 显式给 null', async () => {
    await collect.browseSource('s1', null)

    expect(call()[1].body).toEqual({ parent: null, limit: 200 })
  })

  /** 验证浏览请求透传取消信号。 */
  it('浏览带取消信号，连着展开节点才掐得掉在途请求', async () => {
    const controller = new AbortController()
    await collect.browseSource('s1', null, controller.signal)

    expect(call()[1].signal).toBe(controller.signal)
  })

  /** 验证浏览续页透传游标与自定义分页数量。 */
  it('浏览续页原样传递游标并限制每页数量', async () => {
    await collect.browseSource('s1', 'folder', undefined, {
      limit: 37,
      continuationToken: 'opaque-token',
    })
    expect(call()[1].body).toEqual({
      parent: 'folder',
      limit: 37,
      continuation_token: 'opaque-token',
    })
  })

  /** 验证续页未指定数量时仍携带默认分页上限。 */
  it('续页未指定数量时仍显式声明分页能力', async () => {
    await collect.browseSource('s1', 'folder', undefined, {
      continuationToken: 'opaque-token',
    })
    expect(call()[1].body).toEqual({
      parent: 'folder',
      limit: 200,
      continuation_token: 'opaque-token',
    })
  })

  /** 验证删除数据源使用 DELETE 方法。 */
  it('删数据源走 DELETE', async () => {
    await collect.deleteSource('s1')

    expect(rawCall()[1].method).toBe('DELETE')
  })
})
