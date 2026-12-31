/** @fileoverview 校验模型供应商前端契约类型与后端 OpenAPI 字段一致，并核对用途码、模型种类、接入形态与重排方言枚举跨服务对齐。 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  LlmCredential,
  LlmDeviceLoginPoll,
  LlmDeviceLoginStart,
  LlmModel,
  LlmProbeResult,
  LlmProvider,
  LlmProviderKind,
  LlmProviderPreset,
  LlmPurpose,
  LlmRerankDialect,
  PointEmbeddingModel,
  PointEmbeddingStatus,
} from '@dt/contracts'
import {
  LLM_MODEL_KINDS,
  LLM_PROVIDER_KINDS,
  LLM_PURPOSES,
  LLM_RERANK_DIALECTS,
} from '@dt/contracts'

/** OpenAPI 模式对象的最小结构定义。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// 后端源码根目录路径
const SERVER = join(process.cwd(), '..', 'server')
// 平台服务 OpenAPI 规范文件路径
const SPEC_PATH = join(SERVER, 'services', 'platform-server', 'openapi.json')
// 平台模型供应商枚举定义文件路径
const PLATFORM_ENUMS = join(
  SERVER,
  'services',
  'ai-server',
  'src',
  'ai_server',
  'apps',
  'llm_providers',
  'enums.py',
)
// 助手模型端口定义文件路径
const ASSISTANT_PORTS = join(
  SERVER,
  'services',
  'ai-server',
  'src',
  'ai_assistant',
  'llm',
  'ports.py',
)
// 知识库模型用途定义文件路径
const KNOWLEDGE_PURPOSES = join(
  SERVER,
  'services',
  'ai-server',
  'src',
  'knowledge_server',
  'llm_purposes.py',
)
// 点位嵌入服务定义文件路径
const POINT_EMBEDDING_SERVICES = join(
  SERVER,
  'services',
  'ai-server',
  'src',
  'ai_server',
  'apps',
  'point_embeddings',
  'services.py',
)
// 共享模型目录定义文件路径
const LLMCORE_CATALOG = join(
  SERVER,
  'domain',
  'llmcore',
  'src',
  'llmcore',
  'catalog.py',
)
// 平台数据库迁移脚本目录路径
const PLATFORM_MIGRATIONS = join(
  SERVER,
  'services',
  'platform-server',
  'migrations',
  'versions',
)
// 初始模型供应商建表迁移文件路径
const MIGRATION = join(
  PLATFORM_MIGRATIONS,
  '2026_09_02_1200-c4d8e2a71f35_add_llm_providers.py',
)
// 接入形态扩展迁移文件路径
const ASR_MIGRATION = join(
  PLATFORM_MIGRATIONS,
  '2026_11_30_1000-funasr_catalog_20261130.py',
)
// 最新用途码放宽迁移文件路径
const LATEST_PURPOSE_MIGRATION = join(
  PLATFORM_MIGRATIONS,
  '2026_12_18_1100-point_embed_purpose_20261218.py',
)
// 共享重排方言实现目录路径
const LLMCORE_RERANK_DIR = join(
  SERVER,
  'domain',
  'llmcore',
  'src',
  'llmcore',
  'rerank',
)

const schemas = (
  JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
    components: { schemas: Record<string, OpenApiSchema> }
  }
).components.schemas

/** 提取对象类型的全部键名并映射为必选标记。 */
type Keys<T> = Record<keyof T, true>

// 模型供应商 OpenAPI 模式名称与前端契约字段集合的对照表
const SHAPES: Record<string, Record<string, true>> = {
  LlmProviderOut: {
    id: true,
    name: true,
    kind: true,
    base_url: true,
    api_key_hint: true,
    is_enabled: true,
    extra_body: true,
    options: true,
    models: true,
    notes: true,
    assigned_purposes: true,
    updated_by: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<LlmProvider>,
  LlmProviderKindOut: {
    code: true,
    label: true,
    description: true,
    is_endpoint_required: true,
    is_login_required: true,
    model_kinds: true,
    consumers: true,
    efforts: true,
    rerank_dialects: true,
    presets: true,
  } satisfies Keys<LlmProviderKind>,
  LlmRerankDialectOut: {
    code: true,
    label: true,
    description: true,
  } satisfies Keys<LlmRerankDialect>,
  LlmProviderPresetOut: {
    code: true,
    label: true,
    base_url: true,
  } satisfies Keys<LlmProviderPreset>,
  LlmModelOut: {
    knowledge_reasoning_effort: true,
    name: true,
    kind: true,
    has_vision: true,
    dimensions: true,
  } satisfies Keys<LlmModel>,
  LlmProbeOut: {
    is_ok: true,
    message: true,
    model_names: true,
  } satisfies Keys<LlmProbeResult>,
  LlmPurposeOut: {
    purpose: true,
    label: true,
    description: true,
    kind: true,
    consumer: true,
    is_vision_required: true,
    has_env_default: true,
    provider_id: true,
    provider_name: true,
    model_name: true,
    updated_at: true,
  } satisfies Keys<LlmPurpose>,
  LlmCredentialOut: {
    provider_id: true,
    is_connected: true,
    account_label: true,
    plan_label: true,
    expires_at: true,
    last_refresh_at: true,
    last_error: true,
  } satisfies Keys<LlmCredential>,
  LlmDeviceLoginStartOut: {
    ref: true,
    user_code: true,
    verification_uri: true,
    interval_s: true,
    expires_in_s: true,
  } satisfies Keys<LlmDeviceLoginStart>,
  LlmDeviceLoginPollOut: {
    is_done: true,
    interval_s: true,
    credential: true,
  } satisfies Keys<LlmDeviceLoginPoll>,
  PointEmbeddingModelOut: {
    purpose: true,
    provider_name: true,
    model_name: true,
    dimensions: true,
    is_fallback: true,
  } satisfies Keys<PointEmbeddingModel>,
  PointEmbeddingStatusOut: {
    status: true,
    is_rebuild_required: true,
    total_points: true,
    indexed_points: true,
    pending_points: true,
    failed_points: true,
    active_indexed_points: true,
    configured: true,
    active: true,
    rebuild_epoch: true,
    rebuild_requested_at: true,
    last_indexed_at: true,
    note: true,
  } satisfies Keys<PointEmbeddingStatus>,
}

/** 校验模型供应商契约类型与 OpenAPI 定义一致。 */
describe('@dt/contracts 的模型供应商类型与 openapi.json 的字段一致', () => {
  /** 验证指定模式的字段集合与前端契约声明一致。 */
  it.each(Object.keys(SHAPES))('%s', (schemaName) => {
    const schema = schemas[schemaName]
    expect(schema, `openapi.json 里没有 ${schemaName}`).toBeDefined()
    const actual = Object.keys(schema?.properties ?? {}).sort()
    const declared = Object.keys(SHAPES[schemaName] ?? {}).sort()
    expect(actual).toEqual(declared)
  })

  /** 验证供应商出参不包含明文密钥字段。 */
  it('出参里永远没有密钥明文', () => {
    const provider = schemas['LlmProviderOut']
    expect(Object.keys(provider?.properties ?? {})).not.toContain('api_key')
  })

  /** 验证登录态相关出参不包含令牌字段。 */
  it('登录态那几个出参里永远没有令牌', () => {
    for (const name of ['LlmCredentialOut', 'LlmDeviceLoginPollOut']) {
      const keys = Object.keys(schemas[name]?.properties ?? {})
      expect(keys).not.toContain('access_token')
      expect(keys).not.toContain('refresh_token')
    }
  })
})

/**
 * 提取源码中的点分用途码字面量。
 *
 * @param source 待解析的源码文本。
 */
function quotedDotted(source: string): string[] {
  return [...source.matchAll(/"([a-z]+\.[a-z]+)"/g)].map(
    (match) => match[1] ?? '',
  )
}

/** 校验模型用途码在多方定义间一致。 */
describe('用途码三方逐字一致', () => {
  const platform = [
    ...new Set(quotedDotted(readFileSync(PLATFORM_ENUMS, 'utf8'))),
  ].sort()

  /** 验证平台用途码清单非空。 */
  it('确实读到了平台那份清单（读不到就等于这条闸没跑）', () => {
    expect(platform.length).toBeGreaterThan(0)
  })

  /** 验证前端用途码列表与平台清单一致。 */
  it('前端与平台一致', () => {
    expect([...LLM_PURPOSES].sort()).toEqual(platform)
  })

  /** 验证助手用途码与平台对应子集一致。 */
  it('助手复述的那几条都在平台清单里，且它自己那一族一条不少', () => {
    const assistant = [
      ...new Set(quotedDotted(readFileSync(ASSISTANT_PORTS, 'utf8'))),
    ].sort()
    expect(assistant.length).toBeGreaterThan(0)
    expect(assistant).toEqual(
      platform.filter((code) => code.startsWith('assistant.')),
    )
  })

  /** 验证知识库用途码与平台对应子集一致。 */
  it('知识库复述的那几条都在平台清单里，且它自己那一族一条不少', () => {
    const knowledge = [
      ...new Set(quotedDotted(readFileSync(KNOWLEDGE_PURPOSES, 'utf8'))),
    ].sort()
    expect(knowledge.length).toBeGreaterThan(0)
    expect(knowledge).toEqual(
      platform.filter((code) => code.startsWith('knowledge.')),
    )
  })

  /** 验证点位嵌入用途码与平台对应子集一致。 */
  it('点位智能搜索嵌入复述的那几条都在平台清单里，且平台那一族一条不少', () => {
    const pointEmbedding = [
      ...new Set(quotedDotted(readFileSync(POINT_EMBEDDING_SERVICES, 'utf8'))),
    ].sort()
    expect(pointEmbedding.length).toBeGreaterThan(0)
    expect(
      pointEmbedding.filter((code) => code.startsWith('platform.')),
    ).toEqual(platform.filter((code) => code.startsWith('platform.')))
  })

  /** 验证最新迁移约束中的用途码集合与平台清单一致。 */
  it('迁移里写死的 CHECK 集合与平台清单一致', () => {
    const source = readFileSync(LATEST_PURPOSE_MIGRATION, 'utf8')
    const block = /PURPOSES = \(([\s\S]*?)\n\)/.exec(source)?.[1] ?? ''
    const listed = [...block.matchAll(/'([a-z]+\.[a-z]+)'/g)]
      .map((match) => match[1] ?? '')
      .sort()
    expect(listed).toEqual(platform)
  })

  /** 验证初始建表迁移的用途码集合是当前平台清单的子集。 */
  it('建表那一份的 CHECK 是这一份的子集（迁移只放宽不收窄）', () => {
    const source = readFileSync(MIGRATION, 'utf8')
    const block = /PURPOSES = \(([\s\S]*?)\n\)/.exec(source)?.[1] ?? ''
    const listed = [...block.matchAll(/'([a-z]+\.[a-z]+)'/g)].map(
      (match) => match[1] ?? '',
    )
    expect(listed.length).toBeGreaterThan(0)
    expect(listed.filter((one) => !platform.includes(one))).toEqual([])
  })
})

/** 校验模型种类枚举在多方定义间一致。 */
describe('模型种类两侧逐字一致', () => {
  /**
   * 读取指定文件中命名常量内的模型种类列表。
   *
   * @param path 源码文件路径。
   * @param name 常量名称。
   */
  function kindsOf(path: string, name: string): string[] {
    const source = readFileSync(path, 'utf8')
    const block = new RegExp(`${name}[^=]*= \\(([^)]*)\\)`).exec(source)?.[1]
    return [...(block ?? '').matchAll(/"([a-z]+)"|MODEL_KIND_([A-Z]+)/g)]
      .map((match) => match[1] ?? (match[2] ?? '').toLowerCase())
      .filter((one) => one !== '')
      .sort()
  }

  /** 验证平台模型种类与前端枚举一致。 */
  it('平台的 MODEL_KINDS', () => {
    expect(kindsOf(PLATFORM_ENUMS, 'MODEL_KINDS')).toEqual(
      [...LLM_MODEL_KINDS].sort(),
    )
  })

  /** 验证共享模型目录中的模型种类与前端枚举一致。 */
  it('llmcore 的 MODEL_SPEC_KINDS', () => {
    expect(kindsOf(LLMCORE_CATALOG, 'MODEL_SPEC_KINDS')).toEqual(
      [...LLM_MODEL_KINDS].sort(),
    )
  })
})

/**
 * 提取源码中的接入形态常量字面量。
 *
 * @param source 待解析的源码文本。
 */
function kindLiterals(source: string): string[] {
  return [...source.matchAll(/PROVIDER_KIND_[A-Z_]+ = "([a-z_]+)"/g)].map(
    (match) => match[1] ?? '',
  )
}

/** 校验供应商接入形态在多方定义间一致。 */
describe('接入形态三方逐字一致', () => {
  const platform = [
    ...new Set(kindLiterals(readFileSync(PLATFORM_ENUMS, 'utf8'))),
  ].sort()

  /** 验证平台接入形态清单非空。 */
  it('确实读到了平台那份清单（读不到就等于这条闸没跑）', () => {
    expect(platform.length).toBeGreaterThan(0)
  })

  /** 验证前端接入形态枚举与平台清单一致。 */
  it('前端与平台一致', () => {
    expect([...LLM_PROVIDER_KINDS].sort()).toEqual(platform)
  })

  /** 验证共享库接入形态集合与平台清单一致。 */
  it('llmcore 与平台一致', () => {
    const shared = [
      ...new Set(kindLiterals(readFileSync(LLMCORE_CATALOG, 'utf8'))),
    ].sort()
    expect(shared).toEqual(platform)
  })

  /** 验证助手支持的接入形态覆盖平台全部登记项。 */
  it('助手认得出平台登记的每一种', () => {
    const assistant = [
      ...new Set([
        ...kindLiterals(readFileSync(ASSISTANT_PORTS, 'utf8')),
        ...kindLiterals(readFileSync(LLMCORE_CATALOG, 'utf8')),
      ]),
    ].sort()
    expect(assistant).toEqual(platform)
  })

  /** 验证迁移约束中的接入形态集合与平台清单一致。 */
  it('迁移里写死的 CHECK 集合与平台清单一致', () => {
    const source = readFileSync(ASR_MIGRATION, 'utf8')
    const block = /KINDS = "(.*?)"/.exec(source)?.[1] ?? ''
    const listed = [...block.matchAll(/'([a-z_]+)'/g)]
      .map((match) => match[1] ?? '')
      .sort()
    expect(listed).toEqual(platform)
  })
})

/**
 * 提取源码中的重排方言常量字面量。
 *
 * @param source 待解析的源码文本。
 */
function dialectLiterals(source: string): string[] {
  return [...source.matchAll(/DIALECT_[A-Z_]+ = "([a-z_]+)"/g)].map(
    (match) => match[1] ?? '',
  )
}

/** 校验重排方言在多方定义间一致。 */
describe('重排线形三方逐字一致', () => {
  const platform = [
    ...new Set(dialectLiterals(readFileSync(PLATFORM_ENUMS, 'utf8'))),
  ].sort()

  /** 验证平台重排方言清单非空。 */
  it('确实读到了平台那份清单（读不到就等于这条闸没跑）', () => {
    expect(platform.length).toBeGreaterThan(0)
  })

  /** 验证前端重排方言枚举与平台清单一致。 */
  it('前端与平台一致', () => {
    expect([...LLM_RERANK_DIALECTS].sort()).toEqual(platform)
  })

  /** 验证共享库包含平台登记的全部重排方言。 */
  it('llmcore 装了平台登记的每一套', () => {
    const installed = [
      ...new Set(
        readdirSync(LLMCORE_RERANK_DIR)
          .filter((one) => one.endsWith('.py'))
          .flatMap((one) =>
            dialectLiterals(
              readFileSync(join(LLMCORE_RERANK_DIR, one), 'utf8'),
            ),
          ),
      ),
    ].sort()
    expect(installed).toEqual(platform)
  })
})
