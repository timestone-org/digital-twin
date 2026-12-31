/** @fileoverview 知识库对话接口的请求路径与前缀测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as api from '@/api/knowledgeChat'

const PREFIX = '/api/v1/knowledge' // 知识库服务请求前缀

let requestData: ReturnType<typeof vi.fn<typeof client.requestData>>
let request: ReturnType<typeof vi.fn<typeof client.request>>
let openStream: ReturnType<typeof vi.fn<typeof client.openStream>>

beforeEach(() => {
  requestData = vi
    .fn<typeof client.requestData>()
    .mockResolvedValue({ items: [] })
  request = vi.fn<typeof client.request>().mockResolvedValue(null)
  openStream = vi.fn<typeof client.openStream>()
  vi.spyOn(client, 'requestData').mockImplementation(requestData)
  vi.spyOn(client, 'request').mockImplementation(request)
  vi.spyOn(client, 'openStream').mockImplementation(openStream)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 读取最近一次请求调用的路径与选项。
 * @param spy 需要检查的请求替身
 */
function lastCall(
  spy: ReturnType<typeof vi.fn>,
): [string, Record<string, unknown>] {
  const args = spy.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 知识库对话接口测试。 */
describe('知识库对话的前缀', () => {
  /** 验证会话增删改查请求均使用知识库前缀。 */
  it('列、建、看、改名、归档都打在 knowledge 前缀的 /chat-sessions 上', async () => {
    await api.listSessions()
    expect(lastCall(requestData)[0]).toBe('/chat-sessions')
    expect(lastCall(requestData)[1].baseUrl).toBe(PREFIX)

    requestData.mockResolvedValue({ id: 's1' })
    await api.createSession('锅炉')
    expect(lastCall(requestData)[1].method).toBe('POST')

    await api.readSession('s1')
    expect(lastCall(requestData)[0]).toBe('/chat-sessions/s1')

    await api.renameSession('s1', '新名')
    expect(lastCall(requestData)[1].method).toBe('PATCH')
    expect(lastCall(requestData)[1].body).toEqual({ title: '新名' })

    await api.archiveSession('s1')
    expect(lastCall(requestData)[1].body).toEqual({ is_archived: true })
  })

  /** 验证会话列表默认仅查询未归档会话。 */
  it('列表缺省只要没归档的', async () => {
    await api.listSessions()
    const query = lastCall(requestData)[1].query as Record<string, unknown>
    expect(query.is_archived).toBe('false')
  })

  /** 验证删除会话使用无响应体请求入口。 */
  it('删对话走 request 而不是 requestData', async () => {
    await api.deleteSession('s1')

    expect(requestData).not.toHaveBeenCalled()
    expect(lastCall(request)[0]).toBe('/chat-sessions/s1')
    expect(lastCall(request)[1].method).toBe('DELETE')
  })

  /** 验证推进回合通过事件流接口发送请求。 */
  it('推进一个回合开的是 knowledge 前缀下的事件流', () => {
    api.advanceTurn('s1', { user_text: '嗨', client_tools: ['user.ask'] })

    const [path, options] = lastCall(openStream)
    expect(path).toBe('/chat-sessions/s1:advance')
    expect(options.baseUrl).toBe(PREFIX)
  })
})
