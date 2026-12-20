/**
 * @fileoverview 素材与模型特效接口数据的传输形状定义及前端领域对象映射函数。
 */
import type {
  AssetKind,
  DerivedModelVariant,
  ModelEffect,
  ModelEffectCameraPreset,
  ModelEffectLayer,
  ModelEffectLayerKind,
  ModelEffectManifest,
  ModelEffectOption,
  ModelEffectScenario,
  ModelEffectTheme,
  ModelEffectVarKind,
  ModelEffectVariable,
} from '@dt/contracts'
import { ASSET_KINDS, DERIVED_MODEL_VARIANTS } from '@dt/contracts'

import { TransportError } from './client'

export const VARIANT_STATUSES = ['pending', 'ready', 'failed'] as const // 模型压缩产物状态集合
/** 模型压缩产物状态类型。 */
export type VariantStatus = (typeof VARIANT_STATUSES)[number]

/** 模型素材单档压缩产物信息。 */
export interface AssetVariant {
  variant: DerivedModelVariant
  label: string
  hint: string
  status: VariantStatus
  /** 未生成时为 null。 */
  sizeBytes: number | null
  checksum: string | null
  /** 失败原因描述，其余状态为空串。 */
  error: string
}

/** 素材领域对象。 */
export interface Asset {
  id: string
  /** 持久化素材引用标识。 */
  ref: string
  kind: AssetKind
  name: string
  contentType: string
  sizeBytes: number
  checksum: string
  createdAt: string
  createdBy: string
  /** 模型压缩产物列表，非模型素材为空数组。 */
  variants: AssetVariant[]
  /** 关联的模型特效数量。 */
  effectCount?: number
}

/** 素材类型规格信息，用于选择过滤与上传校验。 */
export interface AssetKindSpec {
  kind: AssetKind
  label: string
  contentTypes: string[]
  maxBytes: number
}

/** 直传表单凭证。 */
export interface UploadTicket {
  assetId: string
  url: string
  /** 需随上传表单提交的签名字段。 */
  fields: Record<string, string>
  expiresSeconds: number
}

/** 素材传输对象结构。 */
export interface AssetWire {
  id: string
  ref: string
  kind: string
  name: string
  content_type: string
  size_bytes: number
  checksum: string
  created_at: string
  created_by: string
  variants?: unknown
  effect_count?: unknown
}

/** 模型压缩产物传输对象结构。 */
export interface AssetVariantWire {
  variant: string
  label: string
  hint: string
  status: string
  size_bytes: number | null
  checksum: string | null
  error: string
}

/** 一类素材登记的线形。 */
export interface AssetKindWire {
  kind: string
  label: string
  content_types: string[]
  max_bytes: number
}

/** 一次直传凭证的线形。 */
export interface UploadTicketWire {
  asset_id: string
  url: string
  fields: Record<string, string>
  expires_seconds: number
}

/** 枚举型特效变量选项线形。 */
export interface ModelEffectOptionWire {
  value: string
  label: string
}

/** 模型特效变量摘要传输对象结构。 */
export interface ModelEffectVariableWire {
  key: string
  label: string
  unit: string
  kind: string
  default_value: number | boolean | string
  min?: number | null
  max?: number | null
  step?: number | null
  description?: string
  options?: ModelEffectOptionWire[]
}

/** 模型特效主题摘要线形。 */
export interface ModelEffectThemeWire {
  key: string
  label: string
  swatch: string
}

/** 模型特效图层摘要线形。 */
export interface ModelEffectLayerWire {
  key: string
  label: string
  kind: string
  default_enabled: boolean
}

/** 模型特效推荐视点线形。 */
export interface ModelEffectCameraPresetWire {
  key: string
  label: string
  position: [number, number, number]
  target: [number, number, number]
  fov: number
}

/** 模型特效自动工况摘要线形。 */
export interface ModelEffectScenarioWire {
  key: string
  label: string
  color: string
  description?: string
  preset_values?: Record<string, number>
}

/** 模型特效清单传输对象结构。 */
export interface ModelEffectManifestWire {
  variables?: ModelEffectVariableWire[]
  themes?: ModelEffectThemeWire[]
  layers?: ModelEffectLayerWire[]
  has_xray?: boolean
  camera_presets?: ModelEffectCameraPresetWire[]
  scenarios?: ModelEffectScenarioWire[]
}

/** 模型特效元信息传输对象结构。 */
export interface ModelEffectWire {
  id: string
  asset_id: string
  name: string
  description: string
  schema_version: number
  size_bytes: number
  checksum: string
  manifest: ModelEffectManifestWire
  created_at: string
  updated_at: string
  created_by: string
}

/**
 * 判断值是否为非数组普通对象。
 * @param value 待检查的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 将未知值安全规范化为字符串。
 * @param value 待转换的值
 */
function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 将未知值安全规范化为有限数字。
 * @param value 待转换的值
 */
function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * 校验并将未知值转换为支持的素材类型。
 * @param value 待转换的素材类型值
 */
function assetKind(value: unknown): AssetKind {
  const found = ASSET_KINDS.find((kind) => kind === value)
  if (found === undefined) {
    throw new TransportError(0, `未知的素材类型：${text(value)}`)
  }
  return found
}

/**
 * 校验并将未知值转换为支持的模型压缩档名称。
 * @param value 待转换的压缩档值
 */
function variantName(value: unknown): DerivedModelVariant {
  const found = DERIVED_MODEL_VARIANTS.find((name) => name === value)
  if (found === undefined) {
    throw new TransportError(0, `未知的压缩档：${text(value)}`)
  }
  return found
}

/**
 * 将未知值转换为压缩档状态，未知值视为待处理。
 * @param value 待转换的状态值
 */
function variantStatus(value: unknown): VariantStatus {
  return VARIANT_STATUSES.find((name) => name === value) ?? 'pending'
}

/**
 * 将压缩档传输数据映射为领域对象。
 * @param raw 原始压缩档数据
 */
function toAssetVariant(raw: unknown): AssetVariant {
  if (!isRecord(raw)) throw new TransportError(0, '压缩档数据格式不对')
  return {
    variant: variantName(raw.variant),
    label: text(raw.label),
    hint: text(raw.hint),
    status: variantStatus(raw.status),
    sizeBytes: typeof raw.size_bytes === 'number' ? raw.size_bytes : null,
    checksum: typeof raw.checksum === 'string' ? raw.checksum : null,
    error: text(raw.error),
  }
}

/**
 * 将素材传输数据映射为领域对象。
 * @param raw 原始素材数据
 */
export function toAsset(raw: unknown): Asset {
  const wire = isRecord(raw) ? (raw as unknown as AssetWire) : null
  if (wire === null) throw new TransportError(0, '素材数据格式不对')
  return {
    id: text(wire.id),
    ref: text(wire.ref),
    kind: assetKind(wire.kind),
    name: text(wire.name),
    contentType: text(wire.content_type),
    sizeBytes: count(wire.size_bytes),
    checksum: text(wire.checksum),
    createdAt: text(wire.created_at),
    createdBy: text(wire.created_by),
    variants: Array.isArray(wire.variants)
      ? wire.variants.map(toAssetVariant)
      : [],
    effectCount: Math.max(0, Math.trunc(count(wire.effect_count))),
  }
}

/**
 * 将素材类型传输数据映射为规格对象。
 * @param raw 原始类型数据
 */
export function toAssetKindSpec(raw: unknown): AssetKindSpec {
  if (!isRecord(raw)) throw new TransportError(0, '素材类型数据格式不对')
  const types = raw.content_types
  return {
    kind: assetKind(raw.kind),
    label: text(raw.label),
    contentTypes: Array.isArray(types) ? types.map(text) : [],
    maxBytes: count(raw.max_bytes),
  }
}

/**
 * 将直传凭证传输数据映射为凭证对象。
 * @param raw 原始凭证数据
 */
export function toUploadTicket(raw: unknown): UploadTicket {
  if (!isRecord(raw)) throw new TransportError(0, '直传凭证格式不对')
  const fields = raw.fields
  return {
    assetId: text(raw.asset_id),
    url: text(raw.url),
    fields: isRecord(fields)
      ? Object.fromEntries(
          Object.entries(fields).map(([key, value]) => [key, text(value)]),
        )
      : {},
    expiresSeconds: count(raw.expires_seconds),
  }
}

/**
 * 将未知值转换为三维向量元组。
 * @param raw 原始坐标数据
 */
function toVec3(raw: unknown): [number, number, number] {
  if (!Array.isArray(raw) || raw.length < 3) return [0, 0, 0]
  return [count(raw[0]), count(raw[1]), count(raw[2])]
}

/**
 * 将未知值规范化为模型特效变量类型。
 * @param raw 原始变量类型值
 */
function toVarKind(raw: unknown): ModelEffectVarKind {
  return raw === 'boolean' || raw === 'enum' ? raw : 'number'
}

/**
 * 将未知值规范化为模型特效图层类型。
 * @param raw 原始图层类型值
 */
function toLayerKind(raw: unknown): ModelEffectLayerKind {
  if (raw === 'thermal' || raw === 'builtin.thermal') return 'thermal'
  if (raw === 'mechanics' || raw === 'builtin.mechanics') return 'mechanics'
  if (raw === 'holoFloor' || raw === 'builtin.holo-floor') return 'holoFloor'
  return 'airflow'
}

/**
 * 将原始数据映射为枚举变量选项，无效时返回 null。
 * @param raw 原始选项数据
 */
function toEffectOption(raw: unknown): ModelEffectOption | null {
  if (!isRecord(raw)) return null
  const value = text(raw.value)
  if (value === '') return null
  return { value, label: text(raw.label) || value }
}

/**
 * 将未知值规范化为变量默认值。
 * @param raw 原始默认值
 */
function toDefaultValue(raw: unknown): number | boolean | string {
  if (
    typeof raw === 'boolean' ||
    typeof raw === 'number' ||
    typeof raw === 'string'
  ) {
    return raw
  }
  return 0
}

/**
 * 将未知值转换为可选数值。
 * @param raw 原始数值
 */
function toOptNumber(raw: unknown): number | null {
  return typeof raw === 'number' ? raw : null
}

/**
 * 将原始数据映射为特效变量摘要，无效时返回 null。
 * @param raw 原始变量数据
 */
function toEffectVariable(raw: unknown): ModelEffectVariable | null {
  if (!isRecord(raw)) return null
  const key = text(raw.key)
  if (key === '') return null
  return {
    key,
    label: text(raw.label) || key,
    unit: text(raw.unit),
    kind: toVarKind(raw.kind),
    defaultValue: toDefaultValue(raw.default_value),
    min: toOptNumber(raw.min),
    max: toOptNumber(raw.max),
    step: toOptNumber(raw.step),
    description: text(raw.description),
    options: Array.isArray(raw.options)
      ? raw.options
          .map(toEffectOption)
          .filter((item): item is ModelEffectOption => item !== null)
      : [],
  }
}

/**
 * 将原始数据映射为特效主题摘要，无效时返回 null。
 * @param raw 原始主题数据
 */
function toEffectTheme(raw: unknown): ModelEffectTheme | null {
  if (!isRecord(raw)) return null
  const key = text(raw.key)
  if (key === '') return null
  return {
    key,
    label: text(raw.label) || key,
    swatch: text(raw.swatch) || '#00d2ff',
  }
}

/**
 * 将原始数据映射为特效图层摘要，无效时返回 null。
 * @param raw 原始图层数据
 */
function toEffectLayer(raw: unknown): ModelEffectLayer | null {
  if (!isRecord(raw)) return null
  const key = text(raw.key)
  if (key === '') return null
  return {
    key,
    label: text(raw.label) || key,
    kind: toLayerKind(raw.kind),
    defaultEnabled: raw.default_enabled !== false,
  }
}

/**
 * 将原始数据映射为推荐视点，无效时返回 null。
 * @param raw 原始视点数据
 */
function toEffectCameraPreset(raw: unknown): ModelEffectCameraPreset | null {
  if (!isRecord(raw)) return null
  const key = text(raw.key)
  if (key === '') return null
  return {
    key,
    label: text(raw.label) || key,
    position: toVec3(raw.position),
    target: toVec3(raw.target),
    fov: count(raw.fov) || 42,
  }
}

/**
 * 将原始数据映射为自动工况摘要，无效时返回 null。
 * @param raw 原始工况数据
 */
function toEffectScenario(raw: unknown): ModelEffectScenario | null {
  if (!isRecord(raw)) return null
  const key = text(raw.key)
  if (key === '') return null
  const rawPresets = raw.preset_values
  const presetValues: Record<string, number> = {}
  if (isRecord(rawPresets)) {
    for (const [k, v] of Object.entries(rawPresets)) {
      if (typeof v === 'number' && Number.isFinite(v)) presetValues[k] = v
    }
  }
  return {
    key,
    label: text(raw.label) || key,
    color: text(raw.color) || '#00e5ff',
    description: text(raw.description),
    presetValues,
  }
}

/**
 * 将原始数据映射为模型特效清单对象。
 * @param raw 原始清单数据
 */
function toEffectManifest(raw: unknown): ModelEffectManifest {
  if (!isRecord(raw)) {
    return {
      variables: [],
      themes: [],
      layers: [],
      hasXray: false,
      cameraPresets: [],
      scenarios: [],
    }
  }
  return {
    variables: Array.isArray(raw.variables)
      ? raw.variables
          .map(toEffectVariable)
          .filter((item): item is ModelEffectVariable => item !== null)
      : [],
    themes: Array.isArray(raw.themes)
      ? raw.themes
          .map(toEffectTheme)
          .filter((item): item is ModelEffectTheme => item !== null)
      : [],
    layers: Array.isArray(raw.layers)
      ? raw.layers
          .map(toEffectLayer)
          .filter((item): item is ModelEffectLayer => item !== null)
      : [],
    hasXray: raw.has_xray === true,
    cameraPresets: Array.isArray(raw.camera_presets)
      ? raw.camera_presets
          .map(toEffectCameraPreset)
          .filter((item): item is ModelEffectCameraPreset => item !== null)
      : [],
    scenarios: Array.isArray(raw.scenarios)
      ? raw.scenarios
          .map(toEffectScenario)
          .filter((item): item is ModelEffectScenario => item !== null)
      : [],
  }
}

/**
 * 将模型特效传输数据映射为领域对象。
 * @param raw 原始特效数据
 */
export function toModelEffect(raw: unknown): ModelEffect {
  if (!isRecord(raw)) throw new TransportError(0, '模型特效数据格式不对')
  return {
    id: text(raw.id),
    assetId: text(raw.asset_id),
    name: text(raw.name),
    description: text(raw.description),
    schemaVersion: count(raw.schema_version) || 1,
    sizeBytes: count(raw.size_bytes),
    checksum: text(raw.checksum),
    manifest: toEffectManifest(raw.manifest),
    createdAt: text(raw.created_at),
    updatedAt: text(raw.updated_at),
    createdBy: text(raw.created_by),
  }
}
