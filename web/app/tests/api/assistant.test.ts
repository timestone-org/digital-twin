/** @fileoverview 验证助手接口的服务前缀、请求参数、能力探测回退与工具回执及写确认行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as assistant from '@/api/assistant'
import * as client from '@/api/client'
import { ASSISTANT_BASE_URL } from '@/config/app'

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>
let streamMock: ReturnType<typeof vi.fn<typeof client.openStream>>

beforeEach(() => {
  requestMock = vi.fn<typeof client.request>().mockResolvedValue({ id: 's1' })
  streamMock = vi.fn<typeof client.openStream>()
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
  vi.spyOn(client, 'openStream').mockImplementation(streamMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次模拟请求的路径与选项。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 助手接口服务前缀与请求格式契约。 */
describe('每一个端点都打在 ai-server 上', () => {
  /** 验证列会话接口使用助手前缀并传递工作面筛选参数。 */
  it('列会话带上工作面筛选', async () => {
    await assistant.listSessions('dashboard-editor')
    const [path, options] = call()
    expect(path).toBe('/sessions')
    expect(options.baseUrl).toBe(ASSISTANT_BASE_URL)
    expect(options.query).toEqual({ surface_kind: 'dashboard-editor' })
  })

  /** 验证建会话接口使用 POST 并传递显式幂等键。 */
  it('建会话是 POST，且带幂等键', async () => {
    await assistant.createSession('dashboard-editor', 'db1', 'key-1')
    const [path, options] = call()
    expect(path).toBe('/sessions')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({
      surface_kind: 'dashboard-editor',
      surface_ref: 'db1',
    })
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-1' })
  })

  /** 验证未提供幂等键时自动生成非空幂等键。 */
  it('不给幂等键时自己生成一个', async () => {
    await assistant.createSession('twin-editor', null)
    const [, options] = call()
    const headers = options.headers as Record<string, string>
    expect(headers['Idempotency-Key']).toMatch(/\S/)
  })

  /** 验证读取会话接口使用助手前缀并定位目标会话。 */
  it('读会话打在子资源上', async () => {
    await assistant.readSession('abc')
    const [path, options] = call()
    expect(path).toBe('/sessions/abc')
    expect(options.baseUrl).toBe(ASSISTANT_BASE_URL)
  })

  /** 验证归档会话通过更新归档标记实现。 */
  it('归档是 PATCH，不是删', async () => {
    await assistant.archiveSession('abc')
    const [path, options] = call()
    expect(path).toBe('/sessions/abc')
    expect(options.method).toBe('PATCH')
    expect(options.body).toEqual({ is_archived: true })
  })

  /** 验证解析附件接口提交文件名与编码内容。 */
  it('解析点表走 base64 放在 JSON 里，不是 multipart', async () => {
    await assistant.parseAttachment('点表.xlsx', 'AAAA')
    const [path, options] = call()
    expect(path).toBe('/attachments:parse')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({
      filename: '点表.xlsx',
      content_base64: 'AAAA',
    })
  })

  /** 验证推进回合使用流式接口并透传中止信号。 */
  it('推进回合走事件流，且把中止信号一路带下去', () => {
    const controller = new AbortController()
    assistant.advanceTurn(
      'abc',
      { surface_kind: 'dashboard-editor', user_text: '在吗' },
      controller.signal,
    )
    const [path, options] = streamMock.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(path).toBe('/sessions/abc:advance')
    expect(options.baseUrl).toBe(ASSISTANT_BASE_URL)
    expect(options.signal).toBe(controller.signal)
  })
})

/** 助手能力探测接口契约。 */
describe('能力探测', () => {
  /** 验证探测成功时原样返回能力配置。 */
  it('取到什么就回什么', async () => {
    requestMock.mockResolvedValue({ is_model_enabled: true, skills: [] })
    const got = await assistant.probeCapability()
    expect(got).toEqual({ is_model_enabled: true, skills: [] })
  })

  /** 验证服务不可用时能力探测返回空值。 */
  it('服务没部署（502）时收成 null 而不是抛', async () => {
    requestMock.mockRejectedValue(new Error('Bad Gateway'))
    await expect(assistant.probeCapability()).resolves.toBeNull()
  })

  /** 验证无权访问时能力探测同样返回空值。 */
  it('没权限（403）时同样收成 null', async () => {
    requestMock.mockRejectedValue(new Error('Forbidden'))
    await expect(assistant.probeCapability()).resolves.toBeNull()
  })
})

/** 客户端工具回执独立提交契约。 */
describe('真实客户端回执单独提交', () => {
  /** 验证工具回执使用独立非流式接口且不随回合取消而中止。 */
  it('使用助手非流式接口且不绑定已取消的回合信号', async () => {
    requestMock.mockResolvedValue({ accepted_call_ids: ['a'] })
    await assistant.saveToolReceipts('s1', [
      { call_id: 'a', output: { is_saved: false } },
    ])
    const [path, options] = call()
    expect(path).toBe('/sessions/s1:receipts')
    expect(options.baseUrl).toBe(ASSISTANT_BASE_URL)
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({
      tool_results: [{ call_id: 'a', output: { is_saved: false } }],
    })
    expect(options.signal).toBeUndefined()
    expect(streamMock).not.toHaveBeenCalled()
  })

  /** 验证服务端未确认全部回执标识时抛出异常。 */
  it('服务端没有确认所有call_id则拒绝宣称已保存', async () => {
    requestMock.mockResolvedValue({ accepted_call_ids: [] })
    await expect(
      assistant.saveToolReceipts('s1', [{ call_id: 'a', error: '保存冲突' }]),
    ).rejects.toThrow('未确认全部工具回执')
  })
})

/** MCP 写操作确认接口契约。 */
describe('MCP写确认接口', () => {
  /** 验证准备写确认仅编码调用标识并提交空对象且不受取消信号影响。 */
  it('prepare只提交调用标识和空对象，不绑定中止信号', async () => {
    await assistant.prepareMcpWrite('s1', 'call/1')
    const [path, options] = call()
    expect(path).toBe('/sessions/s1/mcp-writes/call%2F1:prepare')
    expect(options).toMatchObject({
      baseUrl: ASSISTANT_BASE_URL,
      method: 'POST',
      timeoutMs: 45_000,
      body: {},
    })
    expect(options.signal).toBeUndefined()
  })

  /** 验证提交写确认决定仅包含票据与确认状态。 */
  it('decide只提交票据与用户决定，不转发工具或参数', async () => {
    const decision = {
      ticket: 'ticket-1',
      confirm: false,
      tool_name: 'mcp.fake.write',
      arguments: { changed: true },
    }
    await assistant.decideMcpWrite('s1', 'call-1', decision)
    const [path, options] = call()
    expect(path).toBe('/sessions/s1/mcp-writes/call-1:decide')
    expect(options).toMatchObject({
      baseUrl: ASSISTANT_BASE_URL,
      method: 'POST',
      timeoutMs: 45_000,
      body: { ticket: 'ticket-1', confirm: false },
    })
    expect(options.signal).toBeUndefined()
    expect(streamMock).not.toHaveBeenCalled()
  })
})
