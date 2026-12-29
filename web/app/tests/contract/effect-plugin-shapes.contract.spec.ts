/**
 * @fileoverview 把特效插件相关前端线形契约钉在 `platform-server/openapi.json` 上。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  EFFECT_PLUGIN_CATEGORIES,
  EFFECT_PLUGIN_RUNTIMES,
  EFFECT_PLUGIN_SOURCES,
  EFFECT_PLUGIN_STATUSES,
} from '@dt/contracts'
import type {
  EffectPluginDetailWire,
  EffectPluginFileWire,
  EffectPluginImportWire,
  EffectPluginListWire,
  EffectPluginRefWire,
  EffectPluginThumbnailWire,
  EffectPluginVersionWire,
  EffectPluginWire,
} from '@/api/effectPluginsWire'

/** OpenAPI 属性结构定义。 */
interface OpenApiProperty {
  type?: string
  enum?: readonly unknown[]
  anyOf?: readonly OpenApiProperty[]
  items?: OpenApiProperty
}

/** OpenAPI 参数结构定义。 */
interface OpenApiParameter {
  name: string
  in: string
  schema?: OpenApiProperty
}

/** OpenAPI Schema 字段定义。 */
interface OpenApiSchema {
  properties?: Record<string, OpenApiProperty>
}

/** OpenAPI 文档精简结构定义。 */
interface OpenApiDocument {
  components: { schemas: Record<string, OpenApiSchema> }
  paths: Record<string, Record<string, { parameters?: OpenApiParameter[] }>>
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

const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as OpenApiDocument
const schemas = spec.components.schemas

/** 类型键集完整性校验辅助类型。 */
type Keys<T> = Record<keyof T, true>

/**
 * 提取 OpenAPI 属性及其联合分支中声明的全部字符串枚举取值。
 * @param property OpenAPI 属性定义
 */
function enumValuesOf(property: OpenApiProperty | undefined): string[] {
  if (property === undefined) return []
  const values: string[] = []
  if (property.enum !== undefined) {
    for (const item of property.enum) {
      if (typeof item === 'string') values.push(item)
    }
  }
  if (property.anyOf !== undefined) {
    for (const branch of property.anyOf) {
      values.push(...enumValuesOf(branch))
    }
  }
  return values
}

// 特效插件契约名与前端线形键集映射表
const SHAPES = {
  EffectPluginFileOut: {
    content_type: true,
    path: true,
    sha256: true,
    size_bytes: true,
  } satisfies Keys<EffectPluginFileWire>,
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
  } satisfies Keys<EffectPluginVersionWire>,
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
  } satisfies Keys<EffectPluginWire>,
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
  } satisfies Keys<EffectPluginDetailWire>,
  EffectPluginListOut: {
    esm_enabled: true,
    items: true,
    page: true,
    size: true,
    total: true,
  } satisfies Keys<EffectPluginListWire>,
  EffectPluginImportOut: {
    plugin: true,
    security_warnings: true,
    version: true,
  } satisfies Keys<EffectPluginImportWire>,
  EffectPluginRefOut: {
    asset_id: true,
    asset_name: true,
    effect_id: true,
    effect_name: true,
  } satisfies Keys<EffectPluginRefWire>,
  EffectPluginThumbnailIn: {
    data_url: true,
  } satisfies Keys<EffectPluginThumbnailWire>,
}

/** 验证特效插件契约字段与平台 OpenAPI 定义一致。 */
describe('特效插件线形与 platform-server/openapi.json 字段一致', () => {
  /** 验证单个特效插件契约模型的字段键集完全匹配。 */
  it.each(Object.keys(SHAPES))('%s 的键与后端逐字相等', (schemaName) => {
    const schema = schemas[schemaName]
    expect(schema, `openapi.json 里没有 ${schemaName}`).toBeDefined()
    const actual = Object.keys(schema?.properties ?? {}).sort()
    const mapped = SHAPES[schemaName as keyof typeof SHAPES]
    const declared = Object.keys(mapped).sort()
    expect(actual).toEqual(declared)
  })

  /** 验证特效插件分类、运行时、来源与状态闭合枚举与平台 OpenAPI 一致。 */
  it('特效插件闭合枚举集合与平台 OpenAPI 筛选契约逐项一致', () => {
    const params =
      spec.paths['/api/v1/platform/effect-plugins']?.get?.parameters ?? []
    const byName = new Map(params.map((item) => [item.name, item.schema]))
    expect(enumValuesOf(byName.get('category'))).toEqual([
      ...EFFECT_PLUGIN_CATEGORIES,
    ])
    expect(enumValuesOf(byName.get('runtime'))).toEqual([
      ...EFFECT_PLUGIN_RUNTIMES,
    ])
    expect(enumValuesOf(byName.get('source'))).toEqual([
      ...EFFECT_PLUGIN_SOURCES,
    ])
    expect(enumValuesOf(byName.get('status'))).toEqual([
      ...EFFECT_PLUGIN_STATUSES,
    ])
  })

  /** 验证插件版本发布时间与导入安检告警的可选字段形状与契约一致。 */
  it('published_at 与 security_warnings 字段形状与 OpenAPI 一致', () => {
    expect(
      schemas['EffectPluginVersionOut']?.properties?.['published_at'],
    ).toMatchObject({
      anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
    })
    expect(
      schemas['EffectPluginImportOut']?.properties?.['security_warnings'],
    ).toMatchObject({
      type: 'array',
      items: { type: 'string' },
    })
  })
})
