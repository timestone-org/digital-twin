/** @fileoverview 平台来源表单的既有配置与实际变动字段。 */
import type { KnowledgeSourceMetadataPatch } from '@dt/contracts'
import type { KnowledgeSource, PlatformSourceConfig } from '@/api/knowledge'

// 平台来源可编辑的配置字段
const FIELDS = [
  'path',
  'id_field',
  'title_field',
  'page_param',
  'size_param',
] as const
// 平台来源配置字段默认值
const DEFAULTS: PlatformSourceConfig = {
  path: '',
  id_field: 'row_id',
  title_field: '',
  page_param: 'page',
  size_param: 'size',
}

/**
 * 判断来源是否支持编辑与解绑管理操作。
 * @param source 当前来源
 */
export function supportsSourceManagement(source: KnowledgeSource): boolean {
  return source.kind === 'platform' && source.canChangeIdentity !== undefined
}

/**
 * 读取来源当前生效的配置并补齐默认值。
 * @param source 正在编辑的来源
 */
export function sourceConfig(source?: KnowledgeSource): PlatformSourceConfig {
  const values = { ...DEFAULTS }
  for (const key of FIELDS) {
    const stored = source?.config[key]
    if (typeof stored === 'string' && stored !== '') values[key] = stored
  }
  return values
}

/**
 * 计算相对于原来源发生变更的配置补丁。
 * @param source 原来源
 * @param name 编辑后的名称
 * @param config 编辑后的配置
 */
export function sourcePatch(
  source: KnowledgeSource,
  name: string,
  config: PlatformSourceConfig,
): KnowledgeSourceMetadataPatch {
  const result: KnowledgeSourceMetadataPatch = {}
  if (name !== source.name) result.name = name
  const baseline = sourceConfig(source)
  const changes: Partial<PlatformSourceConfig> = {}
  for (const key of FIELDS) {
    if (config[key] !== baseline[key]) changes[key] = config[key]
  }
  if (Object.keys(changes).length > 0) result.config = changes
  return result
}
