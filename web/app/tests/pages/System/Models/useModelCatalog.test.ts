/** @fileoverview 模型目录状态管理组合式函数的单元测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmProvider, LlmPurpose } from '@dt/contracts'

import * as assistantApi from '@/api/assistant'
import * as knowledgeApi from '@/api/knowledge'
import * as llm from '@/api/llmProviders'
import { useModelCatalog } from '@/pages/System/Models/scripts/useModelCatalog'

/**
 * 构造供应商测试数据。
 * @param id 供应商标识
 * @param assigned 已绑定的用途列表
 */
function provider(id: string, assigned: string[]): LlmProvider {
  return {
    id,
    name: id,
    kind: 'openai_compat',
    base_url: 'https://endpoint/v1',
    api_key_hint: '…1234',
    is_enabled: true,
    extra_body: null,
    options: null,
    models: [],
    notes: '',
    assigned_purposes: assigned,
    updated_by: null,
    created_at: '',
    updated_at: '',
  }
}

/**
 * 构造用途测试数据。
 * @param code 用途编码
 * @param providerId 绑定的供应商标识
 */
function purpose(code: string, providerId: string | null): LlmPurpose {
  return {
    purpose: code,
    label: code,
    description: '',
    kind: 'chat',
    consumer: 'assistant',
    is_vision_required: false,
    has_env_default: true,
    provider_id: providerId,
    provider_name: providerId,
    model_name: providerId === null ? null : 'm',
    updated_at: null,
  }
}

beforeEach(() => {
  vi.spyOn(llm, 'listProviders').mockResolvedValue({
    items: [provider('p1', ['assistant.chat']), provider('p2', [])],
    page: 1,
    size: 200,
    total: 2,
  })
  vi.spyOn(llm, 'listKinds').mockResolvedValue([])
  vi.spyOn(llm, 'listPurposes').mockResolvedValue([
    purpose('assistant.chat', 'p1'),
  ])
  vi.spyOn(assistantApi, 'probeCapability').mockRejectedValue(new Error('x'))
  vi.spyOn(knowledgeApi, 'readCapability').mockRejectedValue(new Error('x'))
  vi.spyOn(llm, 'readPointEmbeddingStatus').mockRejectedValue(new Error('x'))
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 测试模型目录用途变更与向量重建状态更新。 */
describe('useModelCatalog', () => {
  /** 验证清除用途后原供应商不再保留该用途引用。 */
  it('清掉唯一用途后那一路不再显示被指着', async () => {
    vi.spyOn(llm, 'clearPurpose').mockResolvedValue()
    const catalog = useModelCatalog()
    await catalog.reload()
    await catalog.clear('assistant.chat')
    const p1 = catalog.providers.value.find((one) => one.id === 'p1')
    expect(p1?.assigned_purposes).toEqual([])
  })

  /** 验证将用途重新分配给其他供应商后同步更新双方引用列表。 */
  it('把用途指给另一路后两路的计数一起换', async () => {
    vi.spyOn(llm, 'assignPurpose').mockResolvedValue(
      purpose('assistant.chat', 'p2'),
    )
    const catalog = useModelCatalog()
    await catalog.reload()
    await catalog.assign('assistant.chat', 'p2', 'm')
    const byId = new Map(
      catalog.providers.value.map((one) => [one.id, one.assigned_purposes]),
    )
    expect(byId.get('p1')).toEqual([])
    expect(byId.get('p2')).toEqual(['assistant.chat'])
  })

  /** 验证触发点位向量重建后更新状态并在销毁时停止轮询。 */
  it('触发点位向量重建后更新状态并在卸载时停止轮询', async () => {
    vi.useFakeTimers()
    try {
      const rebuilding = {
        status: 'rebuilding' as const,
        is_rebuild_required: false,
        total_points: 10,
        indexed_points: 2,
        pending_points: 8,
        failed_points: 0,
        active_indexed_points: 2,
        configured: {
          purpose: 'platform.embedding',
          provider_name: 'p1',
          model_name: 'embed-1',
          dimensions: 1024,
          is_fallback: false,
        },
        active: null,
        rebuild_epoch: 1,
        rebuild_requested_at: '2026-12-18T00:00:00.000Z',
        last_indexed_at: null,
        note: '正在生成点位向量，还有 8 个点位待处理',
      }
      const ready = {
        ...rebuilding,
        status: 'ready' as const,
        indexed_points: 10,
        pending_points: 0,
        note: null,
      }
      const readSpy = vi
        .spyOn(llm, 'readPointEmbeddingStatus')
        .mockResolvedValue(ready)
      vi.spyOn(llm, 'rebuildPointEmbeddings').mockResolvedValue(rebuilding)

      const catalog = useModelCatalog()
      await catalog.rebuildPoints('full')
      expect(catalog.pointEmbedding.value?.status).toBe('rebuilding')

      await vi.advanceTimersByTimeAsync(3000)
      expect(readSpy).toHaveBeenCalledTimes(1)
      expect(catalog.pointEmbedding.value?.status).toBe('ready')
      catalog.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
