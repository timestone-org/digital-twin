/** @fileoverview 层级图服务接口的契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HierarchyDocument } from '@dt/contracts'

import * as client from '@/api/client'
import * as hierarchy from '@/api/hierarchy'
import { HIERARCHY_BASE_URL } from '@/config/app'

// 示例层级图文档数据
const DOC: HierarchyDocument = {
  schemaVersion: 1,
  templateId: 'case-v1',
  title: '蒸汽计量',
  paper: { width: 1600 },
  viewport: { x: 0, y: 0, zoom: 1 },
  nodes: [],
  edges: [],
}

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>
let requestDataMock: ReturnType<typeof vi.fn<typeof client.requestData>>

beforeEach(() => {
  requestMock = vi.fn<typeof client.request>().mockResolvedValue(null)
  requestDataMock = vi.fn<typeof client.requestData>().mockResolvedValue({})
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestDataMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 层级图服务接口契约测试。 */
describe('层级图服务 API 契约', () => {
  /** 验证能力探测与项目查询的前缀、参数及取消信号。 */
  it('能力探测和项目查询携带层级图前缀与中止信号', async () => {
    const controller = new AbortController()
    await hierarchy.capabilities(controller.signal)
    expect(requestDataMock).toHaveBeenLastCalledWith('/capabilities', {
      baseUrl: HIERARCHY_BASE_URL,
      signal: controller.signal,
      timeoutMs: 3000,
    })

    await hierarchy.listProjects(
      { page: 2, size: 10, q: '空压' },
      controller.signal,
    )
    expect(requestDataMock).toHaveBeenLastCalledWith('/projects', {
      baseUrl: HIERARCHY_BASE_URL,
      query: { page: 2, size: 10, q: '空压' },
      signal: controller.signal,
    })

    await hierarchy.getProject('a/b', controller.signal)
    expect(requestDataMock).toHaveBeenLastCalledWith('/projects/a%2Fb', {
      baseUrl: HIERARCHY_BASE_URL,
      signal: controller.signal,
    })

    await hierarchy.history('a/b', controller.signal)
    expect(requestDataMock).toHaveBeenLastCalledWith(
      '/projects/a%2Fb/versions',
      {
        baseUrl: HIERARCHY_BASE_URL,
        signal: controller.signal,
      },
    )
  })

  /** 验证项目创建、保存、删除与恢复的请求契约。 */
  it('创建、保存、删除与恢复按契约提交方法、幂等键与版本字段', async () => {
    await hierarchy.createProject(DOC, 'idem-1')
    expect(requestDataMock).toHaveBeenLastCalledWith('/projects', {
      baseUrl: HIERARCHY_BASE_URL,
      method: 'POST',
      body: { document: DOC },
      headers: { 'Idempotency-Key': 'idem-1' },
    })

    await hierarchy.createProject(DOC)
    const generatedHeaders = requestDataMock.mock.calls.at(-1)?.[1]?.headers
    expect(generatedHeaders?.['Idempotency-Key']).toBeTruthy()

    await hierarchy.saveProject('p/1', 3, DOC)
    expect(requestDataMock).toHaveBeenLastCalledWith('/projects/p%2F1', {
      baseUrl: HIERARCHY_BASE_URL,
      method: 'PUT',
      body: { revision: 3, document: DOC },
    })

    await hierarchy.deleteProject('p/1')
    expect(requestMock).toHaveBeenLastCalledWith('/projects/p%2F1', {
      baseUrl: HIERARCHY_BASE_URL,
      method: 'DELETE',
    })

    await hierarchy.restoreProject('p/1', 4, 2)
    expect(requestDataMock).toHaveBeenLastCalledWith(
      '/projects/p%2F1:restore',
      {
        baseUrl: HIERARCHY_BASE_URL,
        method: 'POST',
        body: { revision: 4, target_revision: 2 },
      },
    )
  })
})
