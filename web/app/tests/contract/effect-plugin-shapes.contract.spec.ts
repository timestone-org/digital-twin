/**
 * @fileoverview 把特效插件相关前端契约钉在 `platform-server/openapi.json` 上。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** OpenAPI Schema 字段定义。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// 平台服务 OpenAPI 契约文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'openapi.json',
)

const schemas = (
  JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
    components: { schemas: Record<string, OpenApiSchema> }
  }
).components.schemas

// 特效插件契约名与前端字段键集映射表
const SHAPES: Record<string, Record<string, true>> = {
  EffectPluginFileOut: {
    content_type: true,
    path: true,
    sha256: true,
    size_bytes: true,
  },
  EffectPluginVersionOut: {
    api_version: true,
    checksum: true,
    created_at: true,
    created_by: true,
    entry_file: true,
    files: true,
    id: true,
    manifest: true,
    package_size_bytes: true,
    plugin_id: true,
    public_base_url: true,
    published_at: true,
    reference_count: true,
    release_notes: true,
    runtime: true,
    status: true,
    updated_at: true,
    version: true,
  },
  EffectPluginOut: {
    category: true,
    created_at: true,
    created_by: true,
    description: true,
    id: true,
    latest_manifest: true,
    latest_version: true,
    name: true,
    reference_count: true,
    runtime: true,
    slug: true,
    source: true,
    status: true,
    tags: true,
    thumbnail_url: true,
    updated_at: true,
  },
  EffectPluginDetailOut: {
    category: true,
    created_at: true,
    created_by: true,
    description: true,
    id: true,
    latest_manifest: true,
    latest_version: true,
    name: true,
    reference_count: true,
    runtime: true,
    slug: true,
    source: true,
    status: true,
    tags: true,
    thumbnail_url: true,
    updated_at: true,
    versions: true,
  },
  EffectPluginListOut: {
    esm_enabled: true,
    items: true,
    page: true,
    size: true,
    total: true,
  },
  EffectPluginImportOut: {
    plugin: true,
    security_warnings: true,
    version: true,
  },
  EffectPluginRefOut: {
    asset_id: true,
    asset_name: true,
    effect_id: true,
    effect_name: true,
  },
  EffectPluginThumbnailIn: {
    data_url: true,
  },
}

/** 验证特效插件契约字段与平台 OpenAPI 定义一致。 */
describe('特效插件线形与 platform-server/openapi.json 字段一致', () => {
  /** 验证单个特效插件契约模型的字段键集完全匹配。 */
  it.each(Object.keys(SHAPES))('%s', (schemaName) => {
    const schema = schemas[schemaName]
    expect(schema, `openapi.json 里没有 ${schemaName}`).toBeDefined()
    const actual = Object.keys(schema?.properties ?? {}).sort()
    const declared = Object.keys(SHAPES[schemaName] ?? {}).sort()
    expect(actual).toEqual(declared)
  })
})
