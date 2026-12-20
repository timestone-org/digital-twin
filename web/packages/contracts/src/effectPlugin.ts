/**
 * @fileoverview 三维模型特效插件包的元数据、配置表单 Schema 与组合方案契约。
 */
import type { ModelEffectOption, ModelEffectVariable } from './modelEffect'

// 特效插件分类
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
/** 特效插件分类。 */
export type EffectPluginCategory = (typeof EFFECT_PLUGIN_CATEGORIES)[number]

// 特效插件来源
export const EFFECT_PLUGIN_SOURCES = ['builtin', 'uploaded'] as const
/** 特效插件来源。 */
export type EffectPluginSource = (typeof EFFECT_PLUGIN_SOURCES)[number]

// 特效插件运行时类型
export const EFFECT_PLUGIN_RUNTIMES = ['declarative', 'shader', 'esm'] as const
/** 特效插件运行时类型。 */
export type EffectPluginRuntime = (typeof EFFECT_PLUGIN_RUNTIMES)[number]

// 特效插件发布状态
export const EFFECT_PLUGIN_STATUSES = [
  'draft',
  'published',
  'deprecated',
  'disabled',
] as const
/** 特效插件发布状态。 */
export type EffectPluginStatus = (typeof EFFECT_PLUGIN_STATUSES)[number]

// 特效预览舞台几何体类型
export const EFFECT_PLUGIN_STAGE_GEOMETRIES = [
  'box',
  'cylinder',
  'sphere',
  'grid',
] as const
/** 特效预览舞台几何体类型。 */
export type EffectPluginStageGeometry =
  (typeof EFFECT_PLUGIN_STAGE_GEOMETRIES)[number]

// 特效插件配置字段类型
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
/** 特效插件配置字段类型。 */
export type EffectPluginFieldType = (typeof EFFECT_PLUGIN_FIELD_TYPES)[number]

/** 特效插件配置分组。 */
export interface EffectPluginConfigGroup {
  key: string
  label: string
  description?: string
}

/** 特效插件配置字段显示条件。 */
export interface EffectPluginConfigFieldWhen {
  field: string
  op?: 'eq' | 'neq' | 'in'
  value?: unknown
  scope?: 'self' | 'root'
}

/** 特效插件配置字段定义。 */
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

/** 特效插件配置表单 Schema。 */
export interface EffectPluginConfigSchema {
  groups: readonly EffectPluginConfigGroup[]
  fields: readonly EffectPluginConfigField[]
}

/** 特效插件能力声明。 */
export interface EffectPluginCapabilities {
  supportsXray?: boolean
  modifiesModelMaterials?: boolean
  usesModelNodes?: boolean
}

/** 特效插件预览相机参数。 */
export interface EffectPluginPreviewCamera {
  position: readonly [number, number, number]
  target: readonly [number, number, number]
  fov?: number
}

/** 特效插件预览舞台规格。 */
export interface EffectPluginPreviewSpec {
  stageGeometry?: EffectPluginStageGeometry
  stageSize?: readonly [number, number, number]
  camera?: EffectPluginPreviewCamera
}

/** 特效插件预设参数组合。 */
export interface EffectPluginPreset {
  key: string
  label: string
  description?: string
  config: Readonly<Record<string, unknown>>
  variableValues?: Readonly<Record<string, number>>
}

/** 特效插件包声明清单。 */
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

/** 特效插件包内文件元信息。 */
export interface EffectPluginFile {
  path: string
  sizeBytes: number
  contentType: string
  sha256: string
}

/** 特效插件版本信息。 */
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

/** 特效插件摘要信息。 */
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

/** 特效插件详情，含全部版本列表。 */
export interface EffectPluginDetail extends EffectPlugin {
  versions: readonly EffectPluginVersion[]
}

/** 特效插件分页列表响应。 */
export interface EffectPluginList {
  items: readonly EffectPlugin[]
  page: number
  size: number
  total: number
  esmEnabled: boolean
}

/** 导入特效插件包的结果。 */
export interface EffectPluginImportResult {
  plugin: EffectPlugin
  version: EffectPluginVersion
  securityWarnings: readonly string[]
}

/** 组合方案引用的插件文件校验摘要。 */
export interface ModelEffectV2PluginFileStamp {
  path: string
  sha256: string
  contentType?: string
}

/** 模型特效组合方案中的插件实例配置。 */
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
