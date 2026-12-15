/** @fileoverview 模型特效包元信息与声明清单类型。 */

export type ModelEffectVarKind = 'number' | 'boolean' | 'enum'
export type ModelEffectLayerKind =
  'airflow' | 'thermal' | 'mechanics' | 'holoFloor'

export interface ModelEffectOption {
  value: string
  label: string
}

export interface ModelEffectVariable {
  key: string
  label: string
  unit: string
  kind: ModelEffectVarKind
  defaultValue: number | boolean | string
  min: number | null
  max: number | null
  step: number | null
  description: string
  options: readonly ModelEffectOption[]
}

export interface ModelEffectTheme {
  key: string
  label: string
  swatch: string
}

export interface ModelEffectLayer {
  key: string
  label: string
  kind: ModelEffectLayerKind
  defaultEnabled: boolean
}

export interface ModelEffectCameraPreset {
  key: string
  label: string
  position: readonly [number, number, number]
  target: readonly [number, number, number]
  fov: number
}

export interface ModelEffectScenario {
  key: string
  label: string
  color: string
  description: string
  presetValues: Readonly<Record<string, number>>
}

export interface ModelEffectManifest {
  variables: readonly ModelEffectVariable[]
  themes: readonly ModelEffectTheme[]
  layers: readonly ModelEffectLayer[]
  hasXray: boolean
  cameraPresets: readonly ModelEffectCameraPreset[]
  scenarios: readonly ModelEffectScenario[]
}

export interface ModelEffect {
  id: string
  assetId: string
  name: string
  description: string
  schemaVersion: number
  sizeBytes: number
  checksum: string
  manifest: ModelEffectManifest
  createdAt: string
  updatedAt: string
  createdBy: string
}
