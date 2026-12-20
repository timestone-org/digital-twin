/** @fileoverview 订阅账号登录面板筛选规则的单元测试。 */
import { describe, expect, it } from 'vitest'
import type { LlmProvider, LlmProviderKind } from '@dt/contracts'

import { subscriptionAccounts } from '@/pages/System/Models/scripts/subscriptions'

// 供应商形态测试清单
const KINDS: LlmProviderKind[] = [
  {
    code: 'openai_compat',
    label: 'OpenAI 兼容端点',
    description: '',
    is_endpoint_required: true,
    is_login_required: false,
    model_kinds: ['chat', 'embedding'],
    consumers: ['assistant', 'knowledge'],
    efforts: [],
    rerank_dialects: [],
    presets: [],
  },
  {
    code: 'codex_oauth',
    label: 'Codex 订阅',
    description: '',
    is_endpoint_required: false,
    is_login_required: true,
    model_kinds: ['chat'],
    consumers: ['assistant', 'knowledge'],
    efforts: ['low'],
    rerank_dialects: [],
    presets: [],
  },
]

/**
 * 构造供应商测试数据。
 * @param over 需要覆盖的字段
 */
function provider(over: Partial<LlmProvider> = {}): LlmProvider {
  return {
    id: 'p1',
    name: '百炼',
    kind: 'openai_compat',
    base_url: 'https://endpoint/v1',
    api_key_hint: '…1234',
    is_enabled: true,
    extra_body: null,
    options: null,
    models: [],
    notes: '',
    assigned_purposes: [],
    updated_by: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

/** 测试需要展示登录面板的订阅账号筛选逻辑。 */
describe('要登录的那几路', () => {
  /** 验证端点类型供应商不会生成登录面板项。 */
  it('端点那一形态不摆登录面板', () => {
    expect(subscriptionAccounts([provider()], KINDS)).toEqual([])
  })

  /** 验证目录中的订阅型供应商均按标识与名称返回。 */
  it('目录里每一路订阅账号各摆一份，键是那一路的 id', () => {
    const listed = subscriptionAccounts(
      [
        provider(),
        provider({ id: 'p2', name: '我的 Codex', kind: 'codex_oauth' }),
        provider({ id: 'p3', name: '同事的 Codex', kind: 'codex_oauth' }),
      ],
      KINDS,
    )
    expect(listed).toEqual([
      { ref: 'p2', name: '我的 Codex' },
      { ref: 'p3', name: '同事的 Codex' },
    ])
  })

  /** 验证目录中不存在订阅型供应商时返回空列表。 */
  it('目录里一路订阅型都没有时什么都不摆', () => {
    expect(subscriptionAccounts([provider()], KINDS)).toEqual([])
    expect(subscriptionAccounts([], KINDS)).toEqual([])
  })
})
