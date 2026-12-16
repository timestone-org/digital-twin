/**
 * @fileoverview 三维模型特效插件包的元数据、配置表单 Schema 与 v2 组合方案契约。
 * 与 `server/services/platform-server/openapi.json` 的 `EffectPlugin*` 出参对齐。
 */
import type { ModelEffectOption, ModelEffectVariable } from './modelEffect'

export const EFFECT_PLUGIN_CATEGORIES = [
  'fluid',
  'thermal',
  'mechanics',
  'environment',
  'indicator',
  'material',
  'composite',
  'custom',
] as const
export type EffectPluginCategory = (typeof EFFECT_PLUGIN_CATEGORIES)[number]

export const EFFECT_PLUGIN_SOURCES = ['builtin', 'uploaded'] as const
export type EffectPluginSource = (typeof EFFECT_PLUGIN_SOURCES)[number]

export const EFFECT_PLUGIN_RUNTIMES = ['declarative', 'shader', 'esm'] as const
export type EffectPluginRuntime = (typeof EFFECT_PLUGIN_RUNTIMES)[number]

export const EFFECT_PLUGIN_STATUSES = [
  'draft',
  'published',
  'deprecated',
  'disabled',
] as const
export type EffectPluginStatus = (typeof EFFECT_PLUGIN_STATUSES)[number]

export const EFFECT_PLUGIN_STAGE_GEOMETRIES = [
  'box',
  'cylinder',
  'sphere',
  'grid',
] as const
export type EffectPluginStageGeometry =
  (typeof EFFECT_PLUGIN_STAGE_GEOMETRIES)[number]

export const EFFECT_PLUGIN_FIELD_TYPES = [
  'number',
  'boolean',
  'string',
  'select',
  'color',
  'vec3',
  'path3d',
  'bbox3d',
  'nodeName',
  'nodeNameList',
  'materialName',
  'varRef',
  'list',
] as const
export type EffectPluginFieldType = (typeof EFFECT_PLUGIN_FIELD_TYPES)[number]

export interface EffectPluginConfigGroup {
  key: string
  label: string
  description?: string
}

export interface EffectPluginConfigFieldWhen {
  field: string
  op?: 'eq' | 'neq' | 'in'
  value?: unknown
  scope?: 'self' | 'root'
}

export interface EffectPluginConfigField {
  key: string
  label: string
  type: EffectPluginFieldType
  group?: string
  default?: unknown
  help?: string
  unit?: string
  min?: number | null
  max?: number | null
  step?: number | null
  maxLength?: number | null
  placeholder?: string
  minPoints?: number | null
  maxItems?: number | null
  options?: readonly ModelEffectOption[]
  itemFields?: readonly EffectPluginConfigField[]
  when?: EffectPluginConfigFieldWhen | null
}

export interface EffectPluginConfigSchema {
  groups: readonly EffectPluginConfigGroup[]
  fields: readonly EffectPluginConfigField[]
}

export interface EffectPluginCapabilities {
  supportsXray?: boolean
  modifiesModelMaterials?: boolean
  usesModelNodes?: boolean
}

export interface EffectPluginPreviewCamera {
  position: readonly [number, number, number]
  target: readonly [number, number, number]
  fov?: number
}

export interface EffectPluginPreviewSpec {
  stageGeometry?: EffectPluginStageGeometry
  stageSize?: readonly [number, number, number]
  camera?: EffectPluginPreviewCamera
}

export interface EffectPluginPreset {
  key: string
  label: string
  description?: string
  config: Readonly<Record<string, unknown>>
  variableValues?: Readonly<Record<string, number>>
}

export interface EffectPluginManifest {
  apiVersion?: number
  slug?: string
  name?: string
  version?: string
  category?: EffectPluginCategory
  runtime?: EffectPluginRuntime
  entry?: string
  description?: string
  author?: string
  license?: string
  thumbnail?: string
  tags?: readonly string[]
  capabilities?: EffectPluginCapabilities
  preview?: EffectPluginPreviewSpec
  variables?: readonly ModelEffectVariable[]
  configSchema?: EffectPluginConfigSchema
  presets?: readonly EffectPluginPreset[]
}

export interface EffectPluginFile {
  path: string
  sizeBytes: number
  contentType: string
  sha256: string
}

export interface EffectPluginVersion {
  id: string
  pluginId: string
  version: string
  apiVersion: number
  runtime: EffectPluginRuntime
  status: EffectPluginStatus
  entryFile: string
  packageSizeBytes: number
  checksum: string
  manifest: EffectPluginManifest
  files: readonly EffectPluginFile[]
  releaseNotes: string
  publicBaseUrl: string
  referenceCount: number
  publishedAt: string | null
  createdAt: string
  updatedAt: string
  createdBy: string
}

export interface EffectPlugin {
  id: string
  slug: string
  name: string
  description: string
  category: EffectPluginCategory
  source: EffectPluginSource
  runtime: EffectPluginRuntime
  status: EffectPluginStatus
  latestVersion: string
  tags: readonly string[]
  thumbnailUrl: string
  referenceCount: number
  latestManifest: EffectPluginManifest
  createdAt: string
  updatedAt: string
  createdBy: string
}

export interface EffectPluginDetail extends EffectPlugin {
  versions: readonly EffectPluginVersion[]
}

export interface EffectPluginList {
  items: readonly EffectPlugin[]
  page: number
  size: number
  total: number
  esmEnabled: boolean
}

export interface EffectPluginImportResult {
  plugin: EffectPlugin
  version: EffectPluginVersion
  securityWarnings: readonly string[]
}

export interface ModelEffectV2PluginFileStamp {
  path: string
  sha256: string
  contentType?: string
}

export interface ModelEffectV2PluginInstance {
  key: string
  label: string
  pluginId?: string
  pluginSlug: string
  pluginVersion: string
  defaultEnabled: boolean
  config: Record<string, unknown>
  runtime?: EffectPluginRuntime
  entryFile?: string
  checksum?: string
  source?: EffectPluginSource
  files?: readonly ModelEffectV2PluginFileStamp[]
}
