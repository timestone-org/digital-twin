/** @fileoverview 特效插件外部线形数据到领域模型的转换与校验。 */
import {
  EFFECT_PLUGIN_CATEGORIES,
  EFFECT_PLUGIN_FIELD_TYPES,
  EFFECT_PLUGIN_RUNTIMES,
  EFFECT_PLUGIN_SOURCES,
  EFFECT_PLUGIN_STAGE_GEOMETRIES,
  EFFECT_PLUGIN_STATUSES,
  type EffectPlugin,
  type EffectPluginCapabilities,
  type EffectPluginCategory,
  type EffectPluginConfigField,
  type EffectPluginConfigFieldWhen,
  type EffectPluginConfigGroup,
  type EffectPluginConfigSchema,
  type EffectPluginDetail,
  type EffectPluginFieldType,
  type EffectPluginFile,
  type EffectPluginImportResult,
  type EffectPluginList,
  type EffectPluginManifest,
  type EffectPluginPreset,
  type EffectPluginPreviewSpec,
  type EffectPluginRuntime,
  type EffectPluginSource,
  type EffectPluginStageGeometry,
  type EffectPluginStatus,
  type EffectPluginVersion,
  type ModelEffectOption,
  type ModelEffectVarKind,
  type ModelEffectVariable,
} from '@dt/contracts'

import { TransportError } from './client'

/** 通用键值记录类型。 */
type Rec = Record<string, unknown>

/**
 * 判断值是否为非数组对象记录。
 * @param v 待检查值
 */
function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * 读取字符串值，类型不符时返回回退值。
 * @param v 待检查值
 * @param fallback 回退字符串
 */
function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}

/**
 * 读取有限数值，类型不符时返回回退值。
 * @param v 待检查值
 * @param fallback 回退数值
 */
function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/**
 * 读取可选有限数值，类型不符时返回 null。
 * @param v 待检查值
 */
function optNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/**
 * 读取三维向量元组，长度不足时返回回退值。
 * @param v 待检查值
 * @param fallback 回退三维向量
 */
function vec3(
  v: unknown,
  fallback: readonly [number, number, number],
): readonly [number, number, number] {
  if (!Array.isArray(v) || v.length < 3) return fallback
  return [
    num(v[0], fallback[0]),
    num(v[1], fallback[1]),
    num(v[2], fallback[2]),
  ]
}

/**
 * 归一化特效插件分类取值。
 * @param v 原始分类值
 */
function pickCategory(v: unknown): EffectPluginCategory {
  return EFFECT_PLUGIN_CATEGORIES.find((item) => item === v) ?? 'custom'
}

/**
 * 归一化特效插件运行时取值。
 * @param v 原始运行时值
 */
function pickRuntime(v: unknown): EffectPluginRuntime {
  return EFFECT_PLUGIN_RUNTIMES.find((item) => item === v) ?? 'declarative'
}

/**
 * 归一化特效插件来源取值。
 * @param v 原始来源值
 */
function pickSource(v: unknown): EffectPluginSource {
  return EFFECT_PLUGIN_SOURCES.find((item) => item === v) ?? 'uploaded'
}

/**
 * 归一化特效插件状态取值。
 * @param v 原始状态值
 */
function pickStatus(v: unknown): EffectPluginStatus {
  return EFFECT_PLUGIN_STATUSES.find((item) => item === v) ?? 'draft'
}

/**
 * 归一化预览舞台几何类型。
 * @param v 原始舞台类型值
 */
function pickStage(v: unknown): EffectPluginStageGeometry {
  return EFFECT_PLUGIN_STAGE_GEOMETRIES.find((item) => item === v) ?? 'box'
}

/**
 * 归一化配置字段类型取值。
 * @param v 原始字段类型值
 */
function pickFieldType(v: unknown): EffectPluginFieldType {
  return EFFECT_PLUGIN_FIELD_TYPES.find((item) => item === v) ?? 'string'
}

/**
 * 解析单个下拉选项配置。
 * @param raw 原始选项数据
 */
function toOption(raw: unknown): ModelEffectOption | null {
  if (!isRec(raw)) return null
  const value = str(raw.value).trim()
  if (value === '') return null
  return { value, label: str(raw.label).trim() || value }
}

/**
 * 归一化插件变量值类型。
 * @param raw 原始变量类型值
 */
function toVarKind(raw: unknown): ModelEffectVarKind {
  return raw === 'boolean' || raw === 'enum' ? raw : 'number'
}

/**
 * 解析单个插件变量定义。
 * @param raw 原始变量数据
 */
function toVariable(raw: unknown): ModelEffectVariable | null {
  if (!isRec(raw)) return null
  const key = str(raw.key).trim()
  if (key === '') return null
  const dv = raw.defaultValue ?? raw.default_value
  const defaultValue =
    typeof dv === 'number' || typeof dv === 'boolean' || typeof dv === 'string'
      ? dv
      : 0
  return {
    key,
    label: str(raw.label).trim() || key,
    unit: str(raw.unit),
    kind: toVarKind(raw.kind),
    defaultValue,
    min: optNum(raw.min),
    max: optNum(raw.max),
    step: optNum(raw.step),
    description: str(raw.description),
    options: Array.isArray(raw.options)
      ? raw.options
          .map(toOption)
          .filter((item): item is ModelEffectOption => item !== null)
      : [],
  }
}

/**
 * 解析配置字段显隐条件。
 * @param raw 原始条件数据
 */
function toWhen(raw: unknown): EffectPluginConfigFieldWhen | null {
  if (!isRec(raw)) return null
  const field = str(raw.field).trim()
  if (field === '') return null
  const op = raw.op === 'neq' || raw.op === 'in' ? raw.op : ('eq' as const)
  const scope = raw.scope === 'root' ? ('root' as const) : ('self' as const)
  return { field, op, value: raw.value, scope }
}

/**
 * 解析单个配置字段定义。
 * @param raw 原始字段数据
 */
function toConfigField(raw: unknown): EffectPluginConfigField | null {
  if (!isRec(raw)) return null
  const key = str(raw.key).trim()
  if (key === '') return null
  const options = Array.isArray(raw.options)
    ? raw.options
        .map(toOption)
        .filter((item): item is ModelEffectOption => item !== null)
    : []
  const itemFields = Array.isArray(raw.itemFields)
    ? raw.itemFields
        .map(toConfigField)
        .filter((item): item is EffectPluginConfigField => item !== null)
    : []
  const when = toWhen(raw.when)
  return {
    key,
    label: str(raw.label).trim() || key,
    type: pickFieldType(raw.type),
    group: str(raw.group),
    default: raw.default,
    help: str(raw.help),
    unit: str(raw.unit),
    min: optNum(raw.min),
    max: optNum(raw.max),
    step: optNum(raw.step),
    maxLength: optNum(raw.maxLength),
    placeholder: str(raw.placeholder),
    minPoints: optNum(raw.minPoints),
    maxItems: optNum(raw.maxItems),
    options,
    itemFields,
    when,
  }
}

/**
 * 解析插件配置表单结构定义。
 * @param raw 原始结构数据
 */
function toConfigSchema(raw: unknown): EffectPluginConfigSchema {
  if (!isRec(raw)) return { groups: [], fields: [] }
  const groups: EffectPluginConfigGroup[] = Array.isArray(raw.groups)
    ? raw.groups.filter(isRec).map((g) => ({
        key: str(g.key).trim(),
        label: str(g.label).trim() || str(g.key).trim(),
        description: str(g.description),
      }))
    : []
  const fields = Array.isArray(raw.fields)
    ? raw.fields
        .map(toConfigField)
        .filter((item): item is EffectPluginConfigField => item !== null)
    : []
  return { groups: groups.filter((g) => g.key !== ''), fields }
}

/**
 * 解析插件预览场景规格。
 * @param raw 原始预览规格数据
 */
function toPreviewSpec(raw: unknown): EffectPluginPreviewSpec {
  if (!isRec(raw)) return {}
  const cam = isRec(raw.camera)
    ? {
        position: vec3(raw.camera.position, [4.5, 3.2, 5.2]),
        target: vec3(raw.camera.target, [0, 1.2, 0]),
        fov: num(raw.camera.fov, 42),
      }
    : undefined
  return {
    stageGeometry: pickStage(raw.stageGeometry),
    stageSize: vec3(raw.stageSize, [2.4, 2.0, 2.0]),
    ...(cam !== undefined ? { camera: cam } : {}),
  }
}

/**
 * 解析插件能力声明。
 * @param raw 原始能力数据
 */
function toCapabilities(raw: unknown): EffectPluginCapabilities {
  if (!isRec(raw)) return {}
  return {
    supportsXray: raw.supportsXray === true,
    modifiesModelMaterials: raw.modifiesModelMaterials === true,
    usesModelNodes: raw.usesModelNodes === true,
  }
}

/**
 * 解析单个插件预设定义。
 * @param raw 原始预设数据
 */
function toPreset(raw: unknown): EffectPluginPreset | null {
  if (!isRec(raw)) return null
  const key = str(raw.key).trim()
  if (key === '') return null
  const varValues: Record<string, number> = {}
  if (isRec(raw.variableValues)) {
    for (const [k, v] of Object.entries(raw.variableValues)) {
      if (typeof v === 'number' && Number.isFinite(v)) varValues[k] = v
    }
  }
  return {
    key,
    label: str(raw.label).trim() || key,
    description: str(raw.description),
    config: isRec(raw.config) ? raw.config : {},
    variableValues: varValues,
  }
}

/**
 * 解析特效插件清单数据。
 * @param raw 原始清单数据
 */
export function toEffectPluginManifest(raw: unknown): EffectPluginManifest {
  if (!isRec(raw)) return {}
  return {
    apiVersion: num(raw.apiVersion, 1),
    slug: str(raw.slug),
    name: str(raw.name),
    version: str(raw.version),
    category: pickCategory(raw.category),
    runtime: pickRuntime(raw.runtime),
    entry: str(raw.entry),
    description: str(raw.description),
    author: str(raw.author),
    license: str(raw.license),
    thumbnail: str(raw.thumbnail),
    tags: Array.isArray(raw.tags)
      ? raw.tags.filter((item): item is string => typeof item === 'string')
      : [],
    capabilities: toCapabilities(raw.capabilities),
    preview: toPreviewSpec(raw.preview),
    variables: Array.isArray(raw.variables)
      ? raw.variables
          .map(toVariable)
          .filter((item): item is ModelEffectVariable => item !== null)
      : [],
    configSchema: toConfigSchema(raw.configSchema),
    presets: Array.isArray(raw.presets)
      ? raw.presets
          .map(toPreset)
          .filter((item): item is EffectPluginPreset => item !== null)
      : [],
  }
}

/**
 * 解析插件包内单个文件描述。
 * @param raw 原始文件数据
 */
function toPluginFile(raw: unknown): EffectPluginFile | null {
  if (!isRec(raw)) return null
  const path = str(raw.path)
  if (path === '') return null
  return {
    path,
    sizeBytes: num(raw.size_bytes),
    contentType: str(raw.content_type),
    sha256: str(raw.sha256),
  }
}

/**
 * 解析特效插件版本数据。
 * @param raw 原始版本数据
 */
export function toEffectPluginVersion(raw: unknown): EffectPluginVersion {
  if (!isRec(raw)) throw new TransportError(0, '插件版本数据格式不对')
  return {
    id: str(raw.id),
    pluginId: str(raw.plugin_id),
    version: str(raw.version),
    apiVersion: num(raw.api_version, 1),
    runtime: pickRuntime(raw.runtime),
    status: pickStatus(raw.status),
    entryFile: str(raw.entry_file),
    packageSizeBytes: num(raw.package_size_bytes),
    checksum: str(raw.checksum),
    manifest: toEffectPluginManifest(raw.manifest),
    files: Array.isArray(raw.files)
      ? raw.files
          .map(toPluginFile)
          .filter((item): item is EffectPluginFile => item !== null)
      : [],
    releaseNotes: str(raw.release_notes),
    publicBaseUrl: str(raw.public_base_url),
    referenceCount: num(raw.reference_count),
    publishedAt: typeof raw.published_at === 'string' ? raw.published_at : null,
    createdAt: str(raw.created_at),
    updatedAt: str(raw.updated_at),
    createdBy: str(raw.created_by),
  }
}

/**
 * 解析特效插件摘要数据。
 * @param raw 原始插件数据
 */
export function toEffectPlugin(raw: unknown): EffectPlugin {
  if (!isRec(raw)) throw new TransportError(0, '特效插件数据格式不对')
  return {
    id: str(raw.id),
    slug: str(raw.slug),
    name: str(raw.name),
    description: str(raw.description),
    category: pickCategory(raw.category),
    source: pickSource(raw.source),
    runtime: pickRuntime(raw.runtime),
    status: pickStatus(raw.status),
    latestVersion: str(raw.latest_version),
    tags: Array.isArray(raw.tags)
      ? raw.tags.filter((item): item is string => typeof item === 'string')
      : [],
    thumbnailUrl: str(raw.thumbnail_url),
    referenceCount: num(raw.reference_count),
    latestManifest: toEffectPluginManifest(raw.latest_manifest),
    createdAt: str(raw.created_at),
    updatedAt: str(raw.updated_at),
    createdBy: str(raw.created_by),
  }
}

/**
 * 解析包含全部版本的特效插件详情数据。
 * @param raw 原始详情数据
 */
export function toEffectPluginDetail(raw: unknown): EffectPluginDetail {
  if (!isRec(raw)) throw new TransportError(0, '特效插件详情数据格式不对')
  return {
    ...toEffectPlugin(raw),
    versions: Array.isArray(raw.versions)
      ? raw.versions.map(toEffectPluginVersion)
      : [],
  }
}

/**
 * 解析特效插件分页列表数据。
 * @param raw 原始列表数据
 */
export function toEffectPluginList(raw: unknown): EffectPluginList {
  if (!isRec(raw)) throw new TransportError(0, '特效插件列表数据格式不对')
  return {
    items: Array.isArray(raw.items) ? raw.items.map(toEffectPlugin) : [],
    page: num(raw.page, 1),
    size: num(raw.size, 20),
    total: num(raw.total, 0),
    esmEnabled: raw.esm_enabled !== false,
  }
}

/** 插件引用的模型与特效方案摘要。 */
export interface EffectPluginRef {
  assetId: string
  assetName: string
  effectId: string
  effectName: string
}

/**
 * 解析插件引用摘要数据。
 * @param raw 原始引用数据
 */
export function toEffectPluginRef(raw: unknown): EffectPluginRef {
  if (!isRec(raw)) throw new TransportError(0, '插件引用数据格式不对')
  return {
    assetId: str(raw.asset_id),
    assetName: str(raw.asset_name),
    effectId: str(raw.effect_id),
    effectName: str(raw.effect_name),
  }
}

/**
 * 解析特效插件导入回执数据。
 * @param raw 原始回执数据
 */
export function toEffectPluginImportResult(
  raw: unknown,
): EffectPluginImportResult {
  if (!isRec(raw)) throw new TransportError(0, '插件导入回执数据格式不对')
  return {
    plugin: toEffectPlugin(raw.plugin),
    version: toEffectPluginVersion(raw.version),
    securityWarnings: Array.isArray(raw.security_warnings)
      ? raw.security_warnings.filter(
          (item): item is string => typeof item === 'string',
        )
      : [],
  }
}
