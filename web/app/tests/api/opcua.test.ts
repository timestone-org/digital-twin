/**
 * @fileoverview OPC UA 管理面接口的路径形状、请求方法、服务前缀与幂等键测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as opcua from '@/api/opcua'

const OPCUA_PREFIX = '/api/v1/opcua' // OPC UA 管理面接口前缀

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi
    .fn<typeof client.request>()
    .mockResolvedValue({ items: [], page: 1, size: 20, total: 0 })
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次模拟请求的路径与参数对象。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 验证所有管理面请求均使用 OPC UA 服务前缀。 */
describe('每一条请求都打在 opcua 前缀上', () => {
  /** 验证读取与删除请求均设置服务前缀。 */
  it('取数与删除都带 baseUrl', async () => {
    await opcua.listInstances()
    expect(call()[1].baseUrl).toBe(OPCUA_PREFIX)
    await opcua.deleteInstance('i1')
    expect(call()[1].baseUrl).toBe(OPCUA_PREFIX)
  })
})

/** 实例管理接口测试。 */
describe('实例', () => {
  /** 验证实例列表请求携带关键字与分页参数。 */
  it('列表带关键字与分页', async () => {
    await opcua.listInstances({ q: 'plant', page: 2, size: 50 })
    const [path, options] = call()
    expect(path).toBe('/instances')
    expect(options.query).toEqual({ q: 'plant', page: 2, size: 50 })
  })

  /** 验证按标识获取实例详情的路径。 */
  it('详情按 id 取', async () => {
    await opcua.getInstance('i1')
    expect(call()[0]).toBe('/instances/i1')
  })

  /** 验证端口池作为实例子资源访问。 */
  it('端口池是 instances 的子资源', async () => {
    await opcua.getPortPool()
    expect(call()[0]).toBe('/instances/port-pool')
  })

  /** 验证创建实例使用 POST 方法并携带幂等键。 */
  it('创建走 POST 并带幂等键', async () => {
    await opcua.createInstance({
      name: 'plant',
      namespace_uri: 'urn:dt:plant',
      security_policies: ['NoSecurity'],
    })
    const [path, options] = call()
    expect(path).toBe('/instances')
    expect(options.method).toBe('POST')
    expect(options.headers).toHaveProperty('Idempotency-Key')
  })

  /** 验证重复提交同一幂等键时请求头保持不变。 */
  it('同一个幂等键重发时键不变——重试才不会建出第二个实例', async () => {
    const key = opcua.newIdempotencyKey()
    await opcua.createInstance(
      { name: 'a', namespace_uri: 'u', security_policies: ['NoSecurity'] },
      key,
    )
    const first = call()[1].headers
    await opcua.createInstance(
      { name: 'a', namespace_uri: 'u', security_policies: ['NoSecurity'] },
      key,
    )
    expect(call()[1].headers).toEqual(first)
  })

  /** 验证更新实例使用 PUT 方法。 */
  it('更新走 PUT', async () => {
    await opcua.updateInstance('i1', { description: 'x' })
    const [path, options] = call()
    expect(path).toBe('/instances/i1')
    expect(options.method).toBe('PUT')
  })

  /** 验证删除实例使用 DELETE 方法。 */
  it('删除走 DELETE', async () => {
    await opcua.deleteInstance('i1')
    expect(call()[1].method).toBe('DELETE')
  })

  /** 验证实例生命周期动作端点采用冒号动作格式。 */
  it.each(['start', 'stop', 'restart'] as const)(
    '动作端点 :%s 用冒号而不是子路径',
    async (verb) => {
      await opcua.actOnInstance('i1', verb)
      const [path, options] = call()
      expect(path).toBe(`/instances/i1:${verb}`)
      expect(options.method).toBe('POST')
    },
  )
})

/** 地址空间与节点读写接口测试。 */
describe('地址空间', () => {
  /** 验证节点列表挂载在实例路径下并携带查询参数。 */
  it('节点列表挂在实例下', async () => {
    await opcua.listNodes('i1', { q: 'temp' })
    const [path, options] = call()
    expect(path).toBe('/instances/i1/nodes')
    expect(options.query).toEqual({ q: 'temp' })
  })

  /** 验证按标识获取单个节点详情。 */
  it('单个节点按 id 取', async () => {
    await opcua.getNode('i1', 'n1')
    expect(call()[0]).toBe('/instances/i1/nodes/n1')
  })

  /** 验证创建节点使用 POST 方法并携带幂等键。 */
  it('建节点带幂等键', async () => {
    await opcua.createNode('i1', { identifier: 'T1', browse_name: 'T1' })
    const [path, options] = call()
    expect(path).toBe('/instances/i1/nodes')
    expect(options.method).toBe('POST')
    expect(options.headers).toHaveProperty('Idempotency-Key')
  })

  /** 验证更新节点使用 PUT 方法。 */
  it('改节点走 PUT', async () => {
    await opcua.updateNode('i1', 'n1', { browse_name: 'x' })
    const [path, options] = call()
    expect(path).toBe('/instances/i1/nodes/n1')
    expect(options.method).toBe('PUT')
  })

  /** 验证删除节点使用 DELETE 方法。 */
  it('删节点走 DELETE', async () => {
    await opcua.deleteNode('i1', 'n1')
    const [path, options] = call()
    expect(path).toBe('/instances/i1/nodes/n1')
    expect(options.method).toBe('DELETE')
  })

  /** 验证读取节点值作为节点子资源访问。 */
  it('读值是节点的子资源', async () => {
    await opcua.readNodeValue('i1', 'n1')
    expect(call()[0]).toBe('/instances/i1/nodes/n1/value')
  })

  /** 验证写入节点值使用动作端点、幂等键与包装载荷。 */
  it('写值是动作端点，带幂等键，载荷包在 value 里', async () => {
    await opcua.writeNodeValue('i1', 'n1', 42)
    const [path, options] = call()
    expect(path).toBe('/instances/i1/nodes/n1:write')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({ value: 42 })
    expect(options.headers).toHaveProperty('Idempotency-Key')
  })

  /** 验证写入布尔假值与数字零时载荷不会被丢弃。 */
  it('写 false 与 0 不会被当成空值丢掉', async () => {
    await opcua.writeNodeValue('i1', 'n1', false)
    expect(call()[1].body).toEqual({ value: false })
    await opcua.writeNodeValue('i1', 'n1', 0)
    expect(call()[1].body).toEqual({ value: 0 })
  })
})

/** 会话、凭据与信任证书接口测试。 */
describe('会话、凭据与信任证书', () => {
  /** 验证查询实例会话列表路径。 */
  it('会话列表', async () => {
    await opcua.listSessions('i1')
    expect(call()[0]).toBe('/instances/i1/sessions')
  })

  /** 验证凭据列表、创建与删除请求。 */
  it('凭据的增删查', async () => {
    await opcua.listCredentials('i1')
    expect(call()[0]).toBe('/instances/i1/credentials')
    await opcua.createCredential('i1', { username: 'scada' })
    const [path, options] = call()
    expect(path).toBe('/instances/i1/credentials')
    expect(options.body).toEqual({ username: 'scada' })
    await opcua.deleteCredential('i1', 'c1')
    expect(call()[0]).toBe('/instances/i1/credentials/c1')
  })

  /** 验证信任证书资源的路径与请求体格式。 */
  it('信任证书用 kebab-case 的资源名', async () => {
    await opcua.listTrustedCertificates('i1')
    expect(call()[0]).toBe('/instances/i1/trusted-certificates')
    await opcua.addTrustedCertificate('i1', '-----BEGIN CERTIFICATE-----')
    expect(call()[1].body).toEqual({
      certificate_pem: '-----BEGIN CERTIFICATE-----',
    })
    await opcua.deleteTrustedCertificate('i1', 'x1')
    expect(call()[0]).toBe('/instances/i1/trusted-certificates/x1')
  })
})

/** 幂等键生成测试。 */
describe('幂等键', () => {
  /** 验证连续生成的幂等键互不重复。 */
  it('每次生成都不同', () => {
    const keys = new Set(
      Array.from({ length: 200 }, () => opcua.newIdempotencyKey()),
    )
    expect(keys.size).toBe(200)
  })

  /** 验证缺乏全局加密对象时仍能生成非空幂等键。 */
  it('⚠ 不依赖 crypto.randomUUID——纯 HTTP 的内网地址上它不存在', () => {
    const original = Reflect.get(globalThis, 'crypto')
    Reflect.deleteProperty(globalThis, 'crypto')
    try {
      expect(opcua.newIdempotencyKey()).not.toBe('')
    } finally {
      Reflect.set(globalThis, 'crypto', original)
    }
  })
})
