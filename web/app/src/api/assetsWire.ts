/**
 * @fileoverview 素材与模型特效接口数据的传输形状定义及前端领域对象映射函数。
 */
import type {
  AssetKind,
  DerivedModelVariant,
  ModelEffect,
  ModelEffectLayer,
  ModelEffectLayerKind,
  ModelEffectManifest,
  ModelEffectScenario,
  ModelEffectVarKind,
  ModelEffectVariable,
} from '@dt/contracts'
import { ASSET_KINDS, DERIVED_MODEL_VARIANTS } from '@dt/contracts'

import { TransportError } from './client'

const VARIANT_STATUSES = ['pending', 'ready', 'failed'] as const // 模型压缩产物状态集合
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
  variants?: AssetVariantWire[]
  effect_count?: number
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
 * 校验并将素材类型标识收窄为支持的素材类型。
 * @param value 线形素材类型标识
 */
function assetKind(value: string): AssetKind {
  const found = ASSET_KINDS.find((kind) => kind === value)
  if (found === undefined) {
    throw new TransportError(0, `未知的素材类型：${value}`)
  }
  return found
}

/**
 * 校验并将压缩档标识收窄为支持的模型压缩档名称。
 * @param value 线形压缩档标识
 */
function variantName(value: string): DerivedModelVariant {
  const found = DERIVED_MODEL_VARIANTS.find((name) => name === value)
  if (found === undefined) {
    throw new TransportError(0, `未知的压缩档：${value}`)
  }
  return found
}

/**
 * 将压缩档状态标识收窄为已知状态，未知值视为待处理。
 * @param value 线形状态标识
 */
function variantStatus(value: string): VariantStatus {
  return VARIANT_STATUSES.find((name) => name === value) ?? 'pending'
}

/**
 * 将压缩档传输数据映射为领域对象。
 * @param wire 压缩档线形数据
 */
function toAssetVariant(wire: AssetVariantWire): AssetVariant {
  return {
    variant: variantName(wire.variant),
    label: wire.label,
    hint: wire.hint,
    status: variantStatus(wire.status),
    sizeBytes: wire.size_bytes,
    checksum: wire.checksum,
    error: wire.error,
  }
}

/**
 * 将素材传输数据映射为领域对象。
 * @param wire 素材线形数据
 */
export function toAsset(wire: AssetWire): Asset {
  return {
    id: wire.id,
    ref: wire.ref,
    kind: assetKind(wire.kind),
    name: wire.name,
    contentType: wire.content_type,
    sizeBytes: wire.size_bytes,
    checksum: wire.checksum,
    createdAt: wire.created_at,
    createdBy: wire.created_by,
    variants: (wire.variants ?? []).map(toAssetVariant),
    effectCount: wire.effect_count ?? 0,
  }
}

/**
 * 将素材类型传输数据映射为规格对象。
 * @param wire 素材类型线形数据
 */
export function toAssetKindSpec(wire: AssetKindWire): AssetKindSpec {
  return {
    kind: assetKind(wire.kind),
    label: wire.label,
    contentTypes: wire.content_types,
    maxBytes: wire.max_bytes,
  }
}

/**
 * 将直传凭证传输数据映射为凭证对象。
 * @param wire 直传凭证线形数据
 */
export function toUploadTicket(wire: UploadTicketWire): UploadTicket {
  return {
    assetId: wire.asset_id,
    url: wire.url,
    fields: wire.fields,
    expiresSeconds: wire.expires_seconds,
  }
}

/**
 * 将变量类型标识规范化为模型特效变量类型。
 * @param raw 线形变量类型标识
 */
function toVarKind(raw: string): ModelEffectVarKind {
  return raw === 'boolean' || raw === 'enum' ? raw : 'number'
}

/**
 * 将图层类型标识规范化为模型特效图层类型。
 * @param raw 线形图层类型标识或插件标识
 */
function toLayerKind(raw: string): ModelEffectLayerKind {
  if (raw === 'thermal' || raw === 'builtin.thermal') return 'thermal'
  if (raw === 'mechanics' || raw === 'builtin.mechanics') return 'mechanics'
  if (raw === 'holoFloor' || raw === 'builtin.holo-floor') return 'holoFloor'
  return 'airflow'
}

/**
 * 将特效变量线形数据映射为领域对象。
 * @param wire 变量线形数据
 */
function toEffectVariable(wire: ModelEffectVariableWire): ModelEffectVariable {
  return {
    key: wire.key,
    label: wire.label,
    unit: wire.unit,
    kind: toVarKind(wire.kind),
    defaultValue: wire.default_value,
    min: wire.min ?? null,
    max: wire.max ?? null,
    step: wire.step ?? null,
    description: wire.description ?? '',
    options: wire.options ?? [],
  }
}

/**
 * 将特效图层线形数据映射为领域对象。
 * @param wire 图层线形数据
 */
function toEffectLayer(wire: ModelEffectLayerWire): ModelEffectLayer {
  return {
    key: wire.key,
    label: wire.label,
    kind: toLayerKind(wire.kind),
    defaultEnabled: wire.default_enabled,
  }
}

/**
 * 将自动工况线形数据映射为领域对象。
 * @param wire 工况线形数据
 */
function toEffectScenario(wire: ModelEffectScenarioWire): ModelEffectScenario {
  return {
    key: wire.key,
    label: wire.label,
    color: wire.color,
    description: wire.description ?? '',
    presetValues: wire.preset_values ?? {},
  }
}

/**
 * 将模型特效清单线形数据映射为领域对象。
 * @param wire 清单线形数据
 */
function toEffectManifest(wire: ModelEffectManifestWire): ModelEffectManifest {
  return {
    variables: (wire.variables ?? []).map(toEffectVariable),
    themes: wire.themes ?? [],
    layers: (wire.layers ?? []).map(toEffectLayer),
    hasXray: wire.has_xray ?? false,
    cameraPresets: wire.camera_presets ?? [],
    scenarios: (wire.scenarios ?? []).map(toEffectScenario),
  }
}

/**
 * 将模型特效传输数据映射为领域对象。
 * @param wire 模型特效线形数据
 */
export function toModelEffect(wire: ModelEffectWire): ModelEffect {
  return {
    id: wire.id,
    assetId: wire.asset_id,
    name: wire.name,
    description: wire.description,
    schemaVersion: wire.schema_version,
    sizeBytes: wire.size_bytes,
    checksum: wire.checksum,
    manifest: toEffectManifest(wire.manifest),
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
    createdBy: wire.created_by,
  }
}
