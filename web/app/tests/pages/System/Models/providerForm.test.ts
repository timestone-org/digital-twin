/** @fileoverview 供应商表单校验与请求参数转换的单元测试。 */
import { describe, expect, it } from 'vitest'
import type { LlmProviderKind } from '@dt/contracts'

import {
  emptyForm,
  emptyRow,
  formOf,
  optionText,
  parseExtraBody,
  suggestedRow,
  toCreateInput,
  toUpdateInput,
  validateForm,
} from '@/pages/System/Models/scripts/providerForm'

// 兼容端点形态测试定义
const ENDPOINT_KIND: LlmProviderKind = {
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
}

// 支持重排的端点形态测试定义
const RERANK_KIND: LlmProviderKind = {
  ...ENDPOINT_KIND,
  model_kinds: ['chat', 'embedding', 'rerank'],
  rerank_dialects: [
    { code: 'jina', label: 'Jina 兼容', description: '' },
    { code: 'dashscope', label: '原生', description: '' },
  ],
}

// 订阅登录形态测试定义
const LOGIN_KIND: LlmProviderKind = {
  code: 'codex_oauth',
  label: 'Codex 订阅',
  description: '',
  is_endpoint_required: false,
  is_login_required: true,
  model_kinds: ['chat'],
  consumers: ['assistant'],
  efforts: ['low', 'medium', 'high', 'xhigh'],
  rerank_dialects: [],
  presets: [],
}

/** 构造已填完整的供应商表单测试数据。 */
function filled() {
  const form = emptyForm()
  form.name = '百炼'
  form.baseUrl = 'https://endpoint/compatible-mode/v1'
  form.apiKey = 'sk-x'
  form.models = [
    {
      key: 'r1',
      name: 'qwen-plus',
      kind: 'chat',
      hasVision: true,
      dimensions: '',
    },
    {
      key: 'r2',
      name: 'text-embedding-v3',
      kind: 'embedding',
      hasVision: false,
      dimensions: '1024',
    },
  ]
  return form
}

/** 测试供应商表单校验逻辑。 */
describe('校验', () => {
  /** 验证完整合法的表单通过校验。 */
  it('一份填全的表单通过', () => {
    expect(validateForm(filled(), ENDPOINT_KIND, false)).toBeNull()
  })

  /** 验证新建态必须填写密钥而编辑态允许留空。 */
  it('新建态密钥不许空，编辑态可以', () => {
    const form = filled()
    form.apiKey = ''
    expect(validateForm(form, ENDPOINT_KIND, false)).toContain('密钥')
    expect(validateForm(form, ENDPOINT_KIND, true)).toBeNull()
  })

  /** 验证非法端点地址被校验拦截。 */
  it.each([
    ['ftp://x/v1', '端点地址'],
    ['endpoint/v1', '端点地址'],
    ['https://', '端点地址'],
  ])('端点 %s 被拒', (baseUrl, expected) => {
    const form = filled()
    form.baseUrl = baseUrl
    expect(validateForm(form, ENDPOINT_KIND, false)).toContain(expected)
  })

  /** 验证缺少向量维数的嵌入模型被拦截并提示行号。 */
  it('嵌入模型没填维数就拦住，并指到那一行', () => {
    const form = filled()
    const row = form.models[1]
    if (row) row.dimensions = ''
    expect(validateForm(form, ENDPOINT_KIND, false)).toContain('第 2 行')
  })

  /** 验证重复的模型代号被拦截。 */
  it('模型重名拦住', () => {
    const form = filled()
    form.models.push({
      key: 'r3',
      name: 'qwen-plus',
      kind: 'chat',
      hasVision: false,
      dimensions: '',
    })
    expect(validateForm(form, ENDPOINT_KIND, false)).toContain(
      '代号与已有模型重复',
    )
  })

  /** 验证非 JSON 对象的额外请求体被拦截。 */
  it('方言体不是 JSON 对象就拦住', () => {
    const form = filled()
    form.extraBody = '[1, 2]'
    expect(validateForm(form, ENDPOINT_KIND, false)).toContain('JSON 对象')
    form.extraBody = '{not json'
    expect(validateForm(form, ENDPOINT_KIND, false)).toContain('JSON')
  })
})

/** 测试表单与请求参数之间的转换逻辑。 */
describe('换算', () => {
  /** 验证新建入参按模型类型保留维数与看图标记。 */
  it('新建入参：嵌入带维数、对话不带，接图只对对话模型成立', () => {
    const input = toCreateInput(filled(), ENDPOINT_KIND)
    expect(input.models).toEqual([
      { name: 'qwen-plus', kind: 'chat', has_vision: true, dimensions: null },
      {
        name: 'text-embedding-v3',
        kind: 'embedding',
        has_vision: false,
        dimensions: 1024,
      },
    ])
    expect(input.extra_body).toBeNull()
    expect(input.api_key).toBe('sk-x')
  })

  /** 验证更新入参在密钥留空时省略密钥字段。 */
  it('更新入参：密钥留空就不带那一格', () => {
    const form = filled()
    form.apiKey = ''
    expect('api_key' in toUpdateInput(form, ENDPOINT_KIND)).toBe(false)
    form.apiKey = 'sk-new'
    expect(toUpdateInput(form, ENDPOINT_KIND).api_key).toBe('sk-new')
  })

  /** 验证额外请求体字符串正确解析为对象或空值。 */
  it('方言体原样解成对象', () => {
    expect(parseExtraBody(' {"enable_thinking": true} ')).toEqual({
      enable_thinking: true,
    })
    expect(parseExtraBody('')).toBeNull()
  })

  /** 验证已有供应商回填表单时密钥留空并格式化额外请求体。 */
  it('从一路已有的供应商铺表单时密钥留空、方言体格式化回原文', () => {
    const form = formOf({
      id: 'p1',
      name: '百炼',
      kind: 'openai_compat',
      base_url: 'https://endpoint/v1',
      api_key_hint: '…1234',
      is_enabled: false,
      extra_body: { enable_thinking: true },
      options: null,
      models: [
        { name: 'e', kind: 'embedding', has_vision: false, dimensions: 8 },
        { name: 'weird', kind: 'audio', has_vision: false, dimensions: null },
      ],
      notes: '备注',
      assigned_purposes: [],
      updated_by: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    })
    expect(form.apiKey).toBe('')
    expect(form.isEnabled).toBe(false)
    expect(JSON.parse(form.extraBody)).toEqual({ enable_thinking: true })
    expect(form.models[0]).toEqual({
      key: expect.any(String),
      name: 'e',
      kind: 'embedding',
      hasVision: false,
      dimensions: '8',
    })
    expect(form.models[1]?.kind).toBe('chat')
  })

  /** 验证每行模型条目生成唯一键值。 */
  it('每一行都拿到一把不重复的键，删中间一行不会让其余行错位', () => {
    const rows = [emptyRow(), emptyRow(), suggestedRow('qwen-plus')]
    expect(new Set(rows.map((row) => row.key)).size).toBe(3)
  })

  /** 验证根据模型名称推断默认类型与看图能力。 */
  it('端点自报的名字按名猜种类', () => {
    expect(suggestedRow('text-embedding-v3').kind).toBe('embedding')
    expect(suggestedRow('bge-reranker-v2').kind).toBe('rerank')
    expect(suggestedRow('fake-rerank').hasVision).toBe(false)
    expect(suggestedRow('qwen-vl-max').hasVision).toBe(true)
    expect(suggestedRow('qwen-plus')).toEqual({
      key: expect.any(String),
      name: 'qwen-plus',
      kind: 'chat',
      hasVision: false,
      dimensions: '',
    })
  })
})

/** 测试不同供应商形态的校验与转换规则。 */
describe('形态', () => {
  /** 验证登录型供应商无需填写端点和密钥。 */
  it('靠登录的那一路不要求填端点与密钥', () => {
    const form = emptyForm('codex_oauth')
    form.name = '我的 Codex'
    expect(validateForm(form, LOGIN_KIND, false)).toBeNull()
  })

  /** 验证登录型供应商不允许登记不受支持的模型类型。 */
  it('靠登录的那一路登记不了嵌入模型', () => {
    const form = emptyForm('codex_oauth')
    form.name = '我的 Codex'
    form.models = [
      {
        key: 'r1',
        name: 'e',
        kind: 'embedding',
        hasVision: false,
        dimensions: '8',
      },
    ]
    expect(validateForm(form, LOGIN_KIND, false)).toContain('类型不受供应商')
  })

  /** 验证登录型供应商请求参数省略端点、密钥与额外请求体。 */
  it('靠登录的那一路发出去时整格没有端点与密钥', () => {
    const form = emptyForm('codex_oauth')
    form.name = '我的 Codex'
    form.baseUrl = 'https://someone/v1'
    form.apiKey = 'sk-should-not-leave'
    const input = toCreateInput(form, LOGIN_KIND)
    expect(input.kind).toBe('codex_oauth')
    expect('base_url' in input).toBe(false)
    expect('api_key' in input).toBe(false)
    expect('extra_body' in input).toBe(false)
  })

  /** 验证默认推理档位仅在配置且形态支持时提交。 */
  it('推理档位配了才发，且只发给有这一档的形态', () => {
    const login = emptyForm('codex_oauth')
    expect(toCreateInput(login, LOGIN_KIND).options).toBeNull()
    login.defaultEffort = 'high'
    expect(toCreateInput(login, LOGIN_KIND).options).toEqual({
      default_effort: 'high',
    })
    const endpoint = filled()
    endpoint.defaultEffort = 'high'
    expect(toCreateInput(endpoint, ENDPOINT_KIND).options).toBeNull()
  })

  /** 验证回填订阅账号表单时恢复默认推理档位。 */
  it('从一路已有的订阅账号铺表单时读回它的推理档位', () => {
    const form = formOf({
      id: 'p2',
      name: '我的 Codex',
      kind: 'codex_oauth',
      base_url: '',
      api_key_hint: '',
      is_enabled: true,
      extra_body: null,
      options: { default_effort: 'high' },
      models: [
        {
          name: 'gpt-5-codex',
          kind: 'chat',
          has_vision: false,
          dimensions: null,
        },
      ],
      notes: '',
      assigned_purposes: [],
      updated_by: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    })
    expect(form.kind).toBe('codex_oauth')
    expect(form.defaultEffort).toBe('high')
  })

  /** 验证配置项值为非字符串时按未配置处理。 */
  it('形态配置里塞了个不是字符串的值时当没配', () => {
    expect(optionText({ default_effort: 3 }, 'default_effort')).toBe('')
    expect(optionText(null, 'default_effort')).toBe('')
  })

  /** 验证重排接口格式仅在显式选择时写入配置项。 */
  it('端点那一形态带得出重排线形，且没选时不发这一格', () => {
    const form = filled()
    form.models = [
      {
        key: 'r1',
        name: 'gte-rerank',
        kind: 'rerank',
        hasVision: false,
        dimensions: '',
      },
    ]
    expect(toCreateInput(form, RERANK_KIND).options).toBeNull()
    form.rerankDialect = 'dashscope'
    expect(toCreateInput(form, RERANK_KIND).options).toEqual({
      rerank_dialect: 'dashscope',
    })
  })

  /** 验证重排模型转换时清除维数和看图标记。 */
  it('重排模型不带维数：带了的话读侧会把它当成嵌入模型', () => {
    const form = filled()
    form.models = [
      {
        key: 'r1',
        name: 'gte-rerank',
        kind: 'rerank',
        hasVision: true,
        dimensions: '1024',
      },
    ]
    const made = toCreateInput(form, RERANK_KIND).models[0]
    expect(made?.dimensions).toBeNull()
    expect(made?.has_vision).toBe(false)
  })

  /** 验证不支持重排的形态拦截重排模型条目。 */
  it('这一形态登记不了重排时那一行被拦下', () => {
    const form = filled()
    form.models = [
      {
        key: 'r1',
        name: 'gte-rerank',
        kind: 'rerank',
        hasVision: false,
        dimensions: '',
      },
    ]
    expect(validateForm(form, ENDPOINT_KIND, false)).toContain('类型不受供应商')
  })

  /** 验证回填供应商表单时恢复重排接口格式配置。 */
  it('从一路已有的供应商铺表单时读回它的重排线形', () => {
    const form = formOf({
      id: 'p3',
      name: '重排那一路',
      kind: 'openai_compat',
      base_url: 'https://endpoint/api/v1',
      api_key_hint: '…a1b2',
      is_enabled: true,
      extra_body: null,
      options: { rerank_dialect: 'dashscope' },
      models: [
        {
          name: 'gte-rerank',
          kind: 'rerank',
          has_vision: false,
          dimensions: null,
        },
      ],
      notes: '',
      assigned_purposes: [],
      updated_by: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    })
    expect(form.rerankDialect).toBe('dashscope')
    expect(form.models[0]?.kind).toBe('rerank')
  })
})

/** 测试缩维原始维数配置校验与提交。 */
describe('Matryoshka 缩维', () => {
  /** 验证合法的原始维数通过校验并写入创建与更新参数。 */
  it('提交有效的原始维数', () => {
    const form = filled()
    form.mrlSourceDimensions = '4096'
    expect(validateForm(form, ENDPOINT_KIND, false)).toBeNull()
    expect(toCreateInput(form, ENDPOINT_KIND).options).toEqual({
      mrl_source_dimensions: 4096,
    })
    expect(toUpdateInput(form, ENDPOINT_KIND).options).toEqual({
      mrl_source_dimensions: 4096,
    })
  })

  /** 验证非法的原始维数被校验拦截。 */
  it.each(['abc', '0', '1024', '512'])('拦下无效的原始维数 %s', (value) => {
    const form = filled()
    form.mrlSourceDimensions = value
    expect(validateForm(form, ENDPOINT_KIND, false)).toContain('原始维数')
  })
})
