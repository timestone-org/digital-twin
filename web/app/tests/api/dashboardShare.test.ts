/** @fileoverview 大屏发布、取消发布及公开只读接口与映射契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as share from '@/api/dashboardShare'
import {
  toPublicBinding,
  toPublicDashboard,
  toPublicNode,
  toPublication,
} from '@/api/dashboardShareWire'

const PLATFORM_PREFIX = '/api/v1/platform' // 平台服务接口前缀

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi.fn<typeof client.request>().mockResolvedValue({
    id: 'db1',
    is_public: true,
    public_token: 'tok-new',
    name: '总览',
    description: null,
    design_width: 1920,
    design_height: 1080,
    schema_version: 1,
    theme_json: {},
    chrome_json: {},
    nodes: [],
  })
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次请求的路径与配置。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

const UPDATED_AT = '2026-08-17T00:00:00.000Z' // 示例更新时间戳

/** 验证发布态与公开视图的字段映射规则。 */
describe('线形映射', () => {
  /** 验证发布态字段转换为小驼峰命名。 */
  it('发布态字段名转成 camelCase', () => {
    expect(
      toPublication({
        dashboard_id: 'db1',
        is_public: true,
        public_token: 'tok',
        updated_at: UPDATED_AT,
      }),
    ).toEqual({ dashboardId: 'db1', isPublic: true, publicToken: 'tok' })
  })

  /** 验证撤回发布后令牌保持为空值。 */
  it('撤回后令牌是 null，不是空串——空串会被当成一条能用的链接拼出去', () => {
    expect(
      toPublication({
        dashboard_id: 'db1',
        is_public: false,
        public_token: null,
        updated_at: UPDATED_AT,
      }).publicToken,
    ).toBeNull()
  })

  /** 验证公开大屏视图仅映射公开字段而不暴露管理字段。 */
  it('公开视图按后端的真实形状转，每个字段都落到位', () => {
    const payload = toPublicDashboard({
      name: '总览',
      description: null,
      design_width: 1920,
      design_height: 1080,
      schema_version: 1,
      theme_json: { accent: '#101010' },
      chrome_json: {},
      updated_at: '2026-08-14T07:00:00Z',
      nodes: [
        {
          id: 'n1',
          parent_id: null,
          client_key: null,
          module_type: 'demo',
          x: 0,
          y: 0,
          w: 1,
          h: 1,
          z_index: 0,
          is_visible: true,
          config_json: {},
          bindings: [],
        },
      ],
    })

    expect(payload).toMatchObject({
      designWidth: 1920,
      schemaVersion: 1,
      themeJson: { accent: '#101010' },
      updatedAt: '2026-08-14T07:00:00Z',
    })
    expect(payload.nodes[0]?.moduleType).toBe('demo')
    expect('id' in payload).toBe(false)
    expect('projectId' in payload).toBe(false)
    expect('rowVersion' in payload).toBe(false)
  })

  /** 验证公开节点不包含管理面专属字段。 */
  it('公开节点上不会凭空多出管理面才有的字段', () => {
    const node = toPublicNode({
      id: 'n1',
      parent_id: null,
      client_key: null,
      module_type: 'demo',
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      z_index: 0,
      is_visible: true,
      config_json: {},
      bindings: [],
    })

    expect('dashboardId' in node).toBe(false)
    expect('createdAt' in node).toBe(false)
    expect('updatedAt' in node).toBe(false)
  })

  /** 验证公开绑定逐字段映射且不包含管理面专属字段。 */
  it('公开绑定逐字段转，也不凭空多出管理面才有的字段', () => {
    const binding = toPublicBinding({
      id: 'b1',
      field_key: 'value',
      source_kind: 'opcua',
      node_key: 's1:t1',
      static_value_json: null,
      compute_json: null,
      detail_json: null,
      transform_json: { scale: 2, offset: null, round: 1 },
    })

    expect(binding).toEqual({
      id: 'b1',
      fieldKey: 'value',
      sourceKind: 'opcua',
      nodeKey: 's1:t1',
      staticValueJson: null,
      computeJson: null,
      detailJson: null,
      transformJson: { scale: 2, offset: null, round: 1 },
    })
    expect('nodeId' in binding).toBe(false)
    expect('createdAt' in binding).toBe(false)
    expect('updatedAt' in binding).toBe(false)
  })

  /** 验证无法识别的公开绑定来源时抛出传输错误。 */
  it('公开绑定认不出的来源当场抛，与管理面同一套闭合窄化', () => {
    expect(() =>
      toPublicBinding({
        id: 'b1',
        field_key: 'value',
        source_kind: 'opuca',
        node_key: null,
        static_value_json: null,
        compute_json: null,
        detail_json: null,
        transform_json: null,
      }),
    ).toThrow(client.TransportError)
  })
})

/** 验证读取当前发布态接口契约。 */
describe('读当前发布态', () => {
  /** 验证发布态查询使用子资源路径且不携带幂等键。 */
  it('是发布面下的子资源读，不是动作端点，也不带幂等键', async () => {
    const publication = await share.getDashboardPublication('db1')
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1/publication')
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
    expect(options.method).toBeUndefined()
    expect(options.headers).toBeUndefined()
    expect(publication.publicToken).toBe('tok-new')
  })

  /** 验证读取发布态时透传取消信号。 */
  it('带取消信号时把它透下去，关掉弹窗就掐得掉在途那次', async () => {
    const controller = new AbortController()
    await share.getDashboardPublication('db1', controller.signal)

    expect(call()[1].signal).toBe(controller.signal)
  })

  /** 验证未提供取消信号时不写入该字段。 */
  it('不给取消信号时不往请求里塞一个 undefined', async () => {
    await share.getDashboardPublication('db1')

    expect('signal' in call()[1]).toBe(false)
  })
})

/** 验证发布与撤回大屏接口契约。 */
describe('发布与撤回', () => {
  /** 验证发布操作使用动作端点与幂等键并返回新令牌。 */
  it('发布是动作端点，带幂等键，出参给出这一次的新令牌', async () => {
    const published = await share.publishDashboard('db1', 'key-1')
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1:publish')
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
    expect(options.method).toBe('POST')
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-1' })
    expect(published.publicToken).toBe('tok-new')
  })

  /** 验证撤回操作使用动作端点与幂等键。 */
  it('撤回也是动作端点，也带幂等键', async () => {
    await share.unpublishDashboard('db1', 'key-2')
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1:unpublish')
    expect(options.method).toBe('POST')
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-2' })
  })
})

/** 验证公开只读访问接口契约。 */
describe('公开只读', () => {
  /** 验证按令牌获取公开大屏时匿名发起请求。 */
  it('按令牌取，且必须匿名发', async () => {
    const payload = await share.getPublicDashboard('tok-1')
    const [path, options] = call()

    expect(path).toBe('/public-dashboards/tok-1')
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
    expect(options.anonymous).toBe(true)
    expect(payload.name).toBe('总览')
  })

  /** 验证读取公开大屏时透传取消信号。 */
  it('带取消信号时把它透下去，切页时掐得掉在途请求', async () => {
    const controller = new AbortController()
    await share.getPublicDashboard('tok-1', controller.signal)

    expect(call()[1].signal).toBe(controller.signal)
  })

  /** 验证未提供取消信号时不写入该字段。 */
  it('不给取消信号时不往请求里塞一个 undefined', async () => {
    await share.getPublicDashboard('tok-1')

    expect('signal' in call()[1]).toBe(false)
  })
})

/** 验证发布相关错误码常量。 */
describe('错误码', () => {
  /** 验证未发布大屏错误码常量取值。 */
  it('令牌查不到有自己的码；撤回过的与从来没有的都是这一个，不区分', () => {
    expect(share.DASHBOARD_NOT_PUBLISHED_CODE).toBe(41016)
  })
})
