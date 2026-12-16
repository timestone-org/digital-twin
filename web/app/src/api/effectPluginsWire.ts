/**
 * @fileoverview 特效插件 HTTP 线形 → 前端领域类型的严格窄化器（零 `as` 断言）。
 */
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

type Rec = Record<string, unknown>

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function optNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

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

function pickCategory(v: unknown): EffectPluginCategory {
  return EFFECT_PLUGIN_CATEGORIES.find((item) => item === v) ?? 'custom'
}

function pickRuntime(v: unknown): EffectPluginRuntime {
  return EFFECT_PLUGIN_RUNTIMES.find((item) => item === v) ?? 'declarative'
}

function pickSource(v: unknown): EffectPluginSource {
  return EFFECT_PLUGIN_SOURCES.find((item) => item === v) ?? 'uploaded'
}

function pickStatus(v: unknown): EffectPluginStatus {
  return EFFECT_PLUGIN_STATUSES.find((item) => item === v) ?? 'draft'
}

function pickStage(v: unknown): EffectPluginStageGeometry {
  return EFFECT_PLUGIN_STAGE_GEOMETRIES.find((item) => item === v) ?? 'box'
}

function pickFieldType(v: unknown): EffectPluginFieldType {
  return EFFECT_PLUGIN_FIELD_TYPES.find((item) => item === v) ?? 'string'
}

function toOption(raw: unknown): ModelEffectOption | null {
  if (!isRec(raw)) return null
  const value = str(raw.value).trim()
  if (value === '') return null
  return { value, label: str(raw.label).trim() || value }
}

function toVarKind(raw: unknown): ModelEffectVarKind {
  return raw === 'boolean' || raw === 'enum' ? raw : 'number'
}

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

function toWhen(raw: unknown): EffectPluginConfigFieldWhen | null {
  if (!isRec(raw)) return null
  const field = str(raw.field).trim()
  if (field === '') return null
  const op = raw.op === 'neq' || raw.op === 'in' ? raw.op : ('eq' as const)
  const scope = raw.scope === 'root' ? ('root' as const) : ('self' as const)
  return { field, op, value: raw.value, scope }
}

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

function toCapabilities(raw: unknown): EffectPluginCapabilities {
  if (!isRec(raw)) return {}
  return {
    supportsXray: raw.supportsXray === true,
    modifiesModelMaterials: raw.modifiesModelMaterials === true,
    usesModelNodes: raw.usesModelNodes === true,
  }
}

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

/** 线形 → 特效插件清单。 */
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

/** 线形 → 插件不可变版本。 */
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

/** 线形 → 插件列表项。 */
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

/** 线形 → 插件详情（含全部版本）。 */
export function toEffectPluginDetail(raw: unknown): EffectPluginDetail {
  if (!isRec(raw)) throw new TransportError(0, '特效插件详情数据格式不对')
  return {
    ...toEffectPlugin(raw),
    versions: Array.isArray(raw.versions)
      ? raw.versions.map(toEffectPluginVersion)
      : [],
  }
}

/** 线形 → 插件分页列表。 */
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

/** 线形 → 插件引用摘要。 */
export function toEffectPluginRef(raw: unknown): EffectPluginRef {
  if (!isRec(raw)) throw new TransportError(0, '插件引用数据格式不对')
  return {
    assetId: str(raw.asset_id),
    assetName: str(raw.asset_name),
    effectId: str(raw.effect_id),
    effectName: str(raw.effect_name),
  }
}

/** 线形 → 插件导入回执。 */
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
