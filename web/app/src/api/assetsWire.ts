/**
 * @fileoverview 素材出参的线形（后端 snake_case）与它到载荷（camelCase）的映射。
 *
 * ⚠ 逐字段窄化，不写 `as`：后端与前端各改各的时，断言会让错形状一路流进界面，
 * 最后崩在某个深层组件里，而不是在这里说「形状不对」。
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

/** 一档压缩产物的状态。⚠ 与服务端 `VARIANT_STATUSES` 逐字一致。 */
export const VARIANT_STATUSES = ['pending', 'ready', 'failed'] as const
export type VariantStatus = (typeof VARIANT_STATUSES)[number]

/** 一个模型素材的一档压缩产物。 */
export interface AssetVariant {
  variant: DerivedModelVariant
  label: string
  hint: string
  status: VariantStatus
  /** 未压成时为 null，不是 0——0 会在界面上显示成「0 B」，那是个假事实。 */
  sizeBytes: number | null
  checksum: string | null
  /** 失败原因；其余状态是空串。 */
  error: string
}

/** 一个素材。 */
export interface Asset {
  id: string
  /** 落库用的引用串 `asset:<uuid>`。 */
  ref: string
  kind: AssetKind
  name: string
  contentType: string
  sizeBytes: number
  checksum: string
  createdAt: string
  createdBy: string
  /** 压缩档。⚠ 只有模型才有，图片与图标一律空数组。 */
  variants: AssetVariant[]
  /** 关联的模型特效数量；非模型素材为 0。 */
  effectCount?: number
}

/** 一类素材的登记信息，给文件选择器做 accept 与预检。 */
export interface AssetKindSpec {
  kind: AssetKind
  label: string
  contentTypes: string[]
  maxBytes: number
}

/** 一次直传的表单凭证。 */
export interface UploadTicket {
  assetId: string
  url: string
  /** ⚠ 必须原样按序写进表单，且**文件字段排在最后**（见 uploadAsset）。 */
  fields: Record<string, string>
  expiresSeconds: number
}

/** 一个素材的线形。⚠ 键名以 openapi 的 `AssetOut` 为准，由契约用例钉住。 */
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

/** 一档压缩产物的线形。⚠ 键名以 openapi 的 `AssetVariantOut` 为准。 */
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

/** 模型特效变量摘要线形。⚠ 键名与 OpenAPI `ModelEffectVariableOut` 对齐。 */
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

/** 模型特效清单线形。⚠ 键名与 OpenAPI `ModelEffectManifestOut` 对齐。 */
export interface ModelEffectManifestWire {
  variables?: ModelEffectVariableWire[]
  themes?: ModelEffectThemeWire[]
  layers?: ModelEffectLayerWire[]
  has_xray?: boolean
  camera_presets?: ModelEffectCameraPresetWire[]
  scenarios?: ModelEffectScenarioWire[]
}

/** 模型特效元信息线形。⚠ 键名与 OpenAPI `ModelEffectOut` 对齐。 */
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** 后端给的类型串收窄成闭合联合；不认识的一律拒。 */
function assetKind(value: unknown): AssetKind {
  const found = ASSET_KINDS.find((kind) => kind === value)
  if (found === undefined) {
    // ⚠ 不静默回落到某一类：回落的那一类会用错误的对象键去取回，
    // 表现是 404 而不是「这是个没见过的素材类型」
    throw new TransportError(0, `未知的素材类型：${text(value)}`)
  }
  return found
}

/** 后端给的档名收窄成闭合联合；不认识的一律拒。 */
function variantName(value: unknown): DerivedModelVariant {
  const found = DERIVED_MODEL_VARIANTS.find((name) => name === value)
  if (found === undefined) {
    throw new TransportError(0, `未知的压缩档：${text(value)}`)
  }
  return found
}

/** 状态同理收窄；不认识的当成待压缩，界面上至少不会显示成「已就绪」。 */
function variantStatus(value: unknown): VariantStatus {
  return VARIANT_STATUSES.find((name) => name === value) ?? 'pending'
}

/** 线形 → 一档。⚠ 大小与校验和保留 null，不折成 0/空串。 */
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

/** 线形 → 载荷。 */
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

/** 线形 → 类型登记。 */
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

/** 线形 → 直传凭证。 */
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

function toVec3(raw: unknown): [number, number, number] {
  if (!Array.isArray(raw) || raw.length < 3) return [0, 0, 0]
  return [count(raw[0]), count(raw[1]), count(raw[2])]
}

function toVarKind(raw: unknown): ModelEffectVarKind {
  return raw === 'boolean' || raw === 'enum' ? raw : 'number'
}

function toLayerKind(raw: unknown): ModelEffectLayerKind {
  if (raw === 'thermal' || raw === 'builtin.thermal') return 'thermal'
  if (raw === 'mechanics' || raw === 'builtin.mechanics') return 'mechanics'
  if (raw === 'holoFloor' || raw === 'builtin.holo-floor') return 'holoFloor'
  return 'airflow'
}

function toEffectOption(raw: unknown): ModelEffectOption | null {
  if (!isRecord(raw)) return null
  const value = text(raw.value)
  if (value === '') return null
  return { value, label: text(raw.label) || value }
}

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

function toOptNumber(raw: unknown): number | null {
  return typeof raw === 'number' ? raw : null
}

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

/** 线形 → 模型特效载荷。 */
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
