/**
 * @fileoverview 契约：模型供应商、用途分配与订阅凭据 API 统一走 platform 前缀。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as llmProviders from '@/api/llmProviders'
import { PLATFORM_BASE_URL } from '@/config/app'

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

describe('模型供应商目录与探测 API', () => {
  it('列表、创建、更新、删除与探测均携带 platform 前缀与正确动作路径', async () => {
    const controller = new AbortController()
    await llmProviders.listKinds(controller.signal)
    expect(requestDataMock).toHaveBeenLastCalledWith('/llm-provider-kinds', {
      baseUrl: PLATFORM_BASE_URL,
      signal: controller.signal,
    })

    await llmProviders.listProviders({ page: 1, size: 20 }, controller.signal)
    expect(requestDataMock).toHaveBeenLastCalledWith('/llm-providers', {
      baseUrl: PLATFORM_BASE_URL,
      query: { page: 1, size: 20 },
      signal: controller.signal,
    })

    const createBody: llmProviders.LlmProviderCreateInput = {
      name: '百炼',
      kind: 'openai_compat',
      base_url: 'https://endpoint/v1',
      api_key: 'sk-test',
      is_enabled: true,
      models: [
        { name: 'qwen', kind: 'chat', has_vision: false, dimensions: null },
      ],
      notes: '',
    }
    await llmProviders.createProvider(createBody, 'key-1')
    expect(requestDataMock).toHaveBeenLastCalledWith('/llm-providers', {
      baseUrl: PLATFORM_BASE_URL,
      method: 'POST',
      body: createBody,
      headers: { 'Idempotency-Key': 'key-1' },
    })

    await llmProviders.createProvider(createBody)
    expect(
      requestDataMock.mock.calls.at(-1)?.[1]?.headers?.['Idempotency-Key'],
    ).toBeTruthy()

    await llmProviders.updateProvider('p-1', { name: '新名' })
    expect(requestDataMock).toHaveBeenLastCalledWith('/llm-providers/p-1', {
      baseUrl: PLATFORM_BASE_URL,
      method: 'PATCH',
      body: { name: '新名' },
    })

    await llmProviders.deleteProvider('p-1')
    expect(requestMock).toHaveBeenLastCalledWith('/llm-providers/p-1', {
      baseUrl: PLATFORM_BASE_URL,
      method: 'DELETE',
    })

    await llmProviders.probeDraft(
      { kind: 'openai_compat', base_url: 'https://x/v1', api_key: 'sk' },
      controller.signal,
    )
    expect(requestDataMock).toHaveBeenLastCalledWith('/llm-providers:probe', {
      baseUrl: PLATFORM_BASE_URL,
      method: 'POST',
      body: { kind: 'openai_compat', base_url: 'https://x/v1', api_key: 'sk' },
      signal: controller.signal,
    })

    await llmProviders.probeProvider('p-1', controller.signal)
    expect(requestDataMock).toHaveBeenLastCalledWith(
      '/llm-providers/p-1:probe',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'POST',
        signal: controller.signal,
      },
    )
  })
})

describe('用途分配与订阅账号凭据 API', () => {
  it('用途读写清理与设备码登录三步使用约定路径与幂等键', async () => {
    const controller = new AbortController()
    await llmProviders.listPurposes(controller.signal)
    expect(requestDataMock).toHaveBeenLastCalledWith('/llm-purposes', {
      baseUrl: PLATFORM_BASE_URL,
      signal: controller.signal,
    })

    await llmProviders.assignPurpose('assistant.chat', {
      provider_id: 'p-1',
      model_name: 'qwen',
    })
    expect(requestDataMock).toHaveBeenLastCalledWith(
      '/llm-purposes/assistant.chat',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'PUT',
        body: { provider_id: 'p-1', model_name: 'qwen' },
      },
    )

    await llmProviders.clearPurpose('assistant.chat')
    expect(requestMock).toHaveBeenLastCalledWith(
      '/llm-purposes/assistant.chat',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'DELETE',
      },
    )

    await llmProviders.readCredential('p-1', controller.signal)
    expect(requestMock).toHaveBeenLastCalledWith(
      '/llm-providers/p-1/credential',
      {
        baseUrl: PLATFORM_BASE_URL,
        signal: controller.signal,
      },
    )

    await llmProviders.startDeviceLogin('p-1', 'login-key')
    expect(requestDataMock).toHaveBeenLastCalledWith(
      '/llm-providers/p-1/credential:start-login',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'POST',
        headers: { 'Idempotency-Key': 'login-key' },
      },
    )

    await llmProviders.startDeviceLogin('p-1')
    expect(
      requestDataMock.mock.calls.at(-1)?.[1]?.headers?.['Idempotency-Key'],
    ).toBeTruthy()

    await llmProviders.pollDeviceLogin('p-1', 'ref-1', controller.signal)
    expect(requestDataMock).toHaveBeenLastCalledWith(
      '/llm-providers/p-1/credential:poll-login',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'POST',
        body: { ref: 'ref-1' },
        signal: controller.signal,
      },
    )

    await llmProviders.forgetCredential('p-1')
    expect(requestMock).toHaveBeenLastCalledWith(
      '/llm-providers/p-1/credential',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'DELETE',
      },
    )
  })

  it('点位智能搜索嵌入状态查询与重建均携带 platform 前缀与幂等键', async () => {
    const controller = new AbortController()
    await llmProviders.readPointEmbeddingStatus(controller.signal)
    expect(requestDataMock).toHaveBeenLastCalledWith('/llm-point-embeddings', {
      baseUrl: PLATFORM_BASE_URL,
      signal: controller.signal,
    })

    await llmProviders.rebuildPointEmbeddings(
      { mode: 'retry_failed' },
      'rebuild-key-1',
    )
    expect(requestDataMock).toHaveBeenLastCalledWith(
      '/llm-point-embeddings:rebuild',
      {
        baseUrl: PLATFORM_BASE_URL,
        method: 'POST',
        body: { mode: 'retry_failed' },
        headers: { 'Idempotency-Key': 'rebuild-key-1' },
      },
    )
  })
})
